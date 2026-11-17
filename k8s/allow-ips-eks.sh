#!/usr/bin/env bash
# bash k8s/allow-ips-eks.sh [IP|CIDR ...] -- limits who can reach the EKS
# deployment's public load balancer (the gateway, from up-eks.sh) to the given
# IPv4 addresses, or to this computer's public IP if none are given.
#
#   bash k8s/allow-ips-eks.sh                          only this computer
#   bash k8s/allow-ips-eks.sh 203.0.113.7 198.51.100.0/24
#   bash k8s/allow-ips-eks.sh --me 203.0.113.7         this computer and others
#   bash k8s/allow-ips-eks.sh --open                   everyone again (0.0.0.0/0)
#   bash k8s/allow-ips-eks.sh --show                   print the current rules
#
# A bare address is treated as a /32. Each run REPLACES the list; it doesn't
# add to it.
#
# How: it sets the gateway Service's spec.loadBalancerSourceRanges, and
# Kubernetes' AWS cloud provider rewrites the inbound rules of the load
# balancer's security group to match (on every listener port, so it will
# cover 443 too once HTTPS is added). The group is owned by that provider, so
# editing it in the AWS console or with `aws ec2` gets undone the next time it
# syncs the Service; change it with this script instead.
#
# The setting lives on the Service, so it survives re-running up-eks.sh (its
# `kubectl apply` leaves fields it doesn't set alone) but not down-eks.sh,
# which deletes the Service along with its load balancer. Home IPs change now
# and then: if the site stops answering, re-run this script.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

usage() {
  echo "usage: bash k8s/allow-ips-eks.sh [--me] [IP|CIDR ...] | --open | --show" >&2
  exit 2
}

mode=set include_me=0
cidrs=()
for arg in "$@"; do
  case "$arg" in
    --open) mode=open ;;
    --show) mode=show ;;
    --me) include_me=1 ;;
    -h|--help) usage ;;
    -*) usage ;;
    *)
      cidr="$arg"
      [[ "$cidr" == */* ]] || cidr="$cidr/32"
      if ! valid_cidr "$cidr"; then
        echo "error: '$arg' isn't an IPv4 address or CIDR (like 203.0.113.7 or 203.0.113.0/24)." >&2
        exit 2
      fi
      cidrs+=("$cidr")
      ;;
  esac
done
if [ "$mode" != set ] && { [ "${#cidrs[@]}" -gt 0 ] || [ "$include_me" -eq 1 ]; }; then
  usage
fi

require_eks_tools
if ! eks_cluster_exists; then
  echo "error: there's no '$EKS_CLUSTER' EKS cluster in $EKS_REGION. Create it with: bash k8s/up-eks.sh" >&2
  exit 1
fi
use_eks_context
if ! k get service gateway >/dev/null 2>&1; then
  echo "error: the gateway Service isn't deployed yet. Run: bash k8s/up-eks.sh" >&2
  exit 1
fi

# The load balancer's security group(s), from its DNS name. A classic ELB's
# name is the part of the hostname before the first "-".
lb_security_groups() {
  local host name
  host="$(k get service gateway -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')"
  [ -n "$host" ] || return 0
  name="${host%%-*}"
  aws elb describe-load-balancers --region "$EKS_REGION" --load-balancer-names "$name" \
    --query "LoadBalancerDescriptions[0].SecurityGroups[]" --output text 2>/dev/null || true
}

# The distinct source CIDRs of the given security groups' inbound rules, one
# per line. (The provider adds an ICMP rule per range alongside the port
# rules, for path MTU discovery; same sources.)
sg_sources() {
  [ "$#" -gt 0 ] || return 0
  aws ec2 describe-security-groups --region "$EKS_REGION" --group-ids "$@" \
    --query "SecurityGroups[].IpPermissions[].IpRanges[].CidrIp" --output text | tr '\t' '\n' | sort -u
}

# A table of the given security groups' inbound rules.
sg_table() {
  aws ec2 describe-security-groups --region "$EKS_REGION" --group-ids "$@" --output table \
    --query "SecurityGroups[].IpPermissions[].{Protocol: IpProtocol, FromPort: FromPort, ToPort: ToPort, Sources: join(', ', IpRanges[].CidrIp)}"
}

show() {
  local ranges groups
  ranges="$(k get service gateway -o jsonpath='{.spec.loadBalancerSourceRanges}')"
  echo "--- gateway Service loadBalancerSourceRanges: ${ranges:-(not set: everyone, 0.0.0.0/0)}"
  groups="$(lb_security_groups)"
  if [ -z "$groups" ]; then
    echo "--- (couldn't find the load balancer's security group; it may still be being created)"
    return 0
  fi
  echo "--- inbound rules of the load balancer's security group ($groups):"
  # shellcheck disable=SC2086 # one word per group ID
  sg_table $groups
}

if [ "$mode" = show ]; then
  show
  exit 0
fi

if [ "$mode" = open ]; then
  echo "==> Opening the load balancer to everyone (removing loadBalancerSourceRanges)..."
  k patch service gateway --type merge -p '{"spec":{"loadBalancerSourceRanges":null}}' >/dev/null
  want="0.0.0.0/0"
else
  if [ "${#cidrs[@]}" -eq 0 ] || [ "$include_me" -eq 1 ]; then
    me="$(my_ip)"
    echo "==> This computer's public IP: $me"
    cidrs=("$me/32" "${cidrs[@]}")
  fi
  # Drop duplicates, keep the order.
  mapfile -t cidrs < <(printf '%s\n' "${cidrs[@]}" | awk '!seen[$0]++')
  echo "==> Allowing only: ${cidrs[*]}"
  set_lb_source_ranges "${cidrs[@]}"
  want="${cidrs[*]}"
fi

# The cloud provider usually updates the security group within seconds.
echo "==> Waiting for AWS to update the load balancer's security group..."
groups="$(lb_security_groups)"
applied=0
# shellcheck disable=SC2086 # $want is a space-separated list of CIDRs
expect="$(printf '%s\n' $want | sort -u | tr '\n' ' ')"
if [ -n "$groups" ]; then
  for _ in $(seq 30); do
    # shellcheck disable=SC2086
    have="$(sg_sources $groups | tr '\n' ' ')"
    if [ "$have" = "$expect" ]; then
      applied=1
      break
    fi
    sleep 2
  done
fi

show
if [ "$applied" -eq 0 ]; then
  echo "warning: the security group doesn't match yet. Check again in a minute with: bash k8s/allow-ips-eks.sh --show" >&2
  echo "         (events: kubectl describe service gateway -n $NAMESPACE --context $KUBE_CONTEXT)" >&2
  exit 1
fi
echo "==> Done. The load balancer now only accepts traffic from: $want"
