#!/usr/bin/env bash
# bash k8s/up-eks.sh [--reset-db] [--open] -- deploys the images published to GHCR to
# AWS EKS, creating the cluster (eks-cluster.yaml) if it doesn't exist yet.
# Like up-ghcr.sh, but on EKS, and the gateway gets a public load balancer.
# Re-run it to pick up newly published images. See k8s/README.md ("Deploying
# to AWS EKS").
#
#   --reset-db   empty the database (by default its data is kept, since this
#                is a hosted deployment)
#   --open       leave the load balancer open to everyone. By default, if it
#                has no allowed list yet (the first deploy, or after
#                allow-ips-eks.sh --open), only this computer's public IP can
#                reach it; a list set with allow-ips-eks.sh is kept.
#
# Also repairs a cluster an interrupted create left without its node group,
# and stops early, with what to do, if the nodes or the storage add-on
# aren't working (instead of timing out waiting for the pods).
#
# The cluster costs money while it exists (about $0.22/hour, from the Free
# plan's credits). Delete it when you're done with bash k8s/down-eks.sh.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

reset_db=0 open_lb=0
for arg in "$@"; do
  case "$arg" in
    --reset-db) reset_db=1 ;;
    --open) open_lb=1 ;;
    *) echo "usage: bash k8s/up-eks.sh [--reset-db] [--open]" >&2; exit 2 ;;
  esac
done

require_eks_tools

# Looked up now, so a failed lookup stops the script before anything is
# deployed rather than leaving the load balancer open.
if [ "$open_lb" -eq 0 ]; then
  me="$(my_ip)"
fi

if eks_cluster_exists; then
  echo "==> Reusing the '$EKS_CLUSTER' EKS cluster ($EKS_REGION)."
else
  # eksctl can't create the cluster over a stack left behind by an earlier
  # attempt (it fails with "AlreadyExistsException").
  stack="$(eks_stack_status cluster)"
  if [ -n "$stack" ]; then
    echo "error: there's no '$EKS_CLUSTER' EKS cluster, but an earlier attempt left its CloudFormation stack" >&2
    echo "       (eksctl-$EKS_CLUSTER-cluster: $stack). Clean it up with: bash k8s/down-eks.sh, then re-run this script." >&2
    exit 1
  fi
  echo "==> Creating the '$EKS_CLUSTER' EKS cluster in $EKS_REGION (takes 15-20 minutes)..."
  eksctl create cluster -f "$EKS_CONFIG"
fi

# From here on, k() (lib.sh) talks to the EKS cluster instead of kind.
use_eks_context
echo "==> Using the kubectl context '$KUBE_CONTEXT'."

# The node group (the machines the pods run on). eksctl creates it after the
# cluster, so an interrupted create can leave a cluster without one, and
# every pod then stays Pending ("no nodes available to schedule pods").
ng_status="$(eks_nodegroup_status)"
case "$ng_status" in
  ACTIVE|CREATING|UPDATING) ;;
  "")
    echo "==> The cluster has no '$EKS_NODEGROUP' node group (an earlier create was interrupted?). Creating it (3-5 minutes)..."
    eksctl create nodegroup -f "$EKS_CONFIG"
    ;;
  *)
    echo "error: the '$EKS_NODEGROUP' node group is $ng_status, so the cluster has no working nodes. AWS says:" >&2
    aws eks describe-nodegroup --cluster-name "$EKS_CLUSTER" --nodegroup-name "$EKS_NODEGROUP" --region "$EKS_REGION" \
      --query "nodegroup.health.issues[].[code,message]" --output text >&2 || true
    echo "       An instance type the account can't launch is the usual cause (see instanceType in k8s/eks-cluster.yaml)." >&2
    echo "       Fix it, then start over: bash k8s/down-eks.sh && bash k8s/up-eks.sh" >&2
    exit 1
    ;;
esac

echo "==> Waiting for the nodes to be Ready..."
for _ in $(seq 60); do
  [ -n "$(k get nodes -o name 2>/dev/null)" ] && break
  sleep 10
done
if [ -z "$(k get nodes -o name 2>/dev/null)" ]; then
  echo "error: the cluster still has no nodes after 10 minutes. Check: eksctl get nodegroup --cluster $EKS_CLUSTER --region $EKS_REGION" >&2
  exit 1
fi
k wait --for=condition=Ready nodes --all --timeout=600s

# The EBS CSI driver add-on gives Postgres its disk; without it the database
# stays Pending. It reports DEGRADED until its pods have a node, so this
# comes after the nodes.
ebs_status="$(aws eks describe-addon --cluster-name "$EKS_CLUSTER" --addon-name aws-ebs-csi-driver --region "$EKS_REGION" \
  --query addon.status --output text 2>/dev/null || true)"
if [ -z "$ebs_status" ]; then
  echo "error: the aws-ebs-csi-driver add-on isn't installed (an earlier create was interrupted?). Install it with:" >&2
  echo "         eksctl utils associate-iam-oidc-provider -f k8s/eks-cluster.yaml --approve" >&2
  echo "         eksctl create addon -f k8s/eks-cluster.yaml" >&2
  echo "       or start over: bash k8s/down-eks.sh && bash k8s/up-eks.sh" >&2
  exit 1
fi
if [ "$ebs_status" != ACTIVE ]; then
  echo "==> Waiting for the EBS storage add-on ($ebs_status)..."
  if ! aws eks wait addon-active --cluster-name "$EKS_CLUSTER" --addon-name aws-ebs-csi-driver --region "$EKS_REGION"; then
    echo "error: the aws-ebs-csi-driver add-on didn't become ACTIVE. Check: eksctl get addon --cluster $EKS_CLUSTER --region $EKS_REGION" >&2
    exit 1
  fi
fi

# The database password, JWT keys, and internal API key (generated on the
# first deploy, never committed), and the GHCR pull secret. Both are kept on
# later runs; down-eks.sh deletes them with the namespace.
ensure_secrets
ensure_pull_secret

first_deploy=1
if k get deployment gateway >/dev/null 2>&1; then
  first_deploy=0
fi

echo "==> Applying manifests (overlays/eks)..."
k apply -k "$K8S_DIR/overlays/eks"

# Restrict the load balancer to this computer straight away: on the first
# deploy, AWS is still creating it, so it never serves anyone else. The
# manifests don't set loadBalancerSourceRanges, so `apply` above keeps
# whatever allow-ips-eks.sh set earlier; only an empty list is filled in.
if [ "$open_lb" -eq 0 ]; then
  if [ -z "$(k get service gateway -o jsonpath='{.spec.loadBalancerSourceRanges}')" ]; then
    echo "==> Allowing only this computer ($me) to reach the load balancer (others: bash k8s/allow-ips-eks.sh; everyone: --open)."
    set_lb_source_ranges "$me/32"
  else
    echo "==> Keeping the load balancer's allowed list: $(k get service gateway -o jsonpath='{.spec.loadBalancerSourceRanges[*]}')"
  fi
fi

# "latest" never changes name, so `apply` alone doesn't notice a newer image.
# Restarting starts new pods, which re-check the registry (imagePullPolicy:
# Always). Skipped on the first deploy, whose pods are already new.
if [ "$first_deploy" -eq 0 ]; then
  echo "==> Restarting pods to pick up newly published images..."
  k rollout restart deployment "${SERVICES[@]}"
  k rollout restart statefulset postgres
fi

# Longer than on kind: the first start also creates and attaches an EBS volume.
echo "==> Waiting for the database..."
k rollout status statefulset postgres --timeout=600s

if [ "$reset_db" -eq 1 ]; then
  echo "==> Resetting the database (initdb.sql, then each service's migrations)..."
  reset_database
fi

echo "==> Waiting for the services..."
for svc in "${SERVICES[@]}"; do
  k rollout status deployment "$svc" --timeout=300s
done

# AWS fills in the load balancer's DNS name a minute or so after the Service
# is created.
echo "==> Waiting for the load balancer's address..."
host=""
for _ in $(seq 60); do
  host="$(k get service gateway -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')"
  [ -n "$host" ] && break
  sleep 5
done
if [ -z "$host" ]; then
  echo "error: the gateway's load balancer has no address yet. Check: kubectl describe service gateway -n $NAMESPACE --context $KUBE_CONTEXT" >&2
  exit 1
fi
GATEWAY_URL="http://$host"

# A new load balancer's DNS name takes a few minutes to resolve, and its
# health checks a little longer to pass.
echo "==> Waiting for $GATEWAY_URL to answer (a new load balancer takes a few minutes)..."
for _ in $(seq 60); do
  curl -s -m 5 -o /dev/null "$GATEWAY_URL/health" && break
  sleep 5
done

echo "==> Status:"
if ! print_status; then
  echo "error: the gateway isn't answering yet, or reports a service as unhealthy." >&2
  echo "       A brand-new load balancer can take up to ~10 minutes; re-run this script, or see k8s/README.md (Deploying to AWS EKS)." >&2
  exit 1
fi

echo
echo "==> Deployed to EKS. Storefront: $GATEWAY_URL/   API: $GATEWAY_URL/api"
ranges="$(k get service gateway -o jsonpath='{.spec.loadBalancerSourceRanges[*]}')"
echo "    Access:     ${ranges:-everyone (0.0.0.0/0)}   (change: bash k8s/allow-ips-eks.sh)"
echo "    Pods:       kubectl get pods -n $NAMESPACE --context $KUBE_CONTEXT"
echo "    Update:     bash k8s/up-eks.sh   (after publishing new images)"
echo "    Tear down:  bash k8s/down-eks.sh (stops the billing)"
