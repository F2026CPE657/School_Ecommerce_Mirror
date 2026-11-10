#!/usr/bin/env bash
# bash k8s/down-eks.sh [--yes] -- deletes the EKS cluster (eks-cluster.yaml)
# and everything deployed to it, including the database's data, so it stops
# costing money. Asks first unless --yes is given.
#
# The namespace goes first: deleting it while the cluster still runs lets
# Kubernetes delete the gateway's load balancer and the database's EBS
# volume. Deleting the cluster directly can leave both behind in the AWS
# account, still billing.
#
# Also cleans up after a create that failed or was interrupted: a cluster
# without nodes, or eksctl's CloudFormation stacks with no cluster at all.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

yes=0
for arg in "$@"; do
  case "$arg" in
    --yes) yes=1 ;;
    *) echo "usage: bash k8s/down-eks.sh [--yes]" >&2; exit 2 ;;
  esac
done

require_eks_tools

cluster=0
eks_cluster_exists && cluster=1
cluster_stack="$(eks_stack_status cluster)"
nodegroup_stack="$(eks_stack_status "nodegroup-$EKS_NODEGROUP")"

if [ "$cluster" -eq 0 ] && [ -z "$cluster_stack" ] && [ -z "$nodegroup_stack" ]; then
  echo "==> There's no '$EKS_CLUSTER' EKS cluster in $EKS_REGION, and nothing left over from one; nothing to do."
  exit 0
fi

if [ "$yes" -eq 0 ]; then
  read -rp "Delete the '$EKS_CLUSTER' EKS cluster ($EKS_REGION) and everything in it, including the database? [y/N] " answer
  case "$answer" in
    y|Y|yes|YES) ;;
    *) echo "Cancelled."; exit 1 ;;
  esac
fi

if [ "$cluster" -eq 1 ]; then
  use_eks_context

  echo "==> Deleting the '$NAMESPACE' namespace (the load balancer and the database volume go with it)..."
  kubectl --context "$KUBE_CONTEXT" delete namespace "$NAMESPACE" --ignore-not-found --timeout=10m

  # Deleting the claim starts the EBS volume's deletion; wait for it to
  # finish while the EBS driver is still there to do it.
  echo "==> Waiting for the database's EBS volume to be deleted..."
  for _ in $(seq 60); do
    [ -z "$(kubectl --context "$KUBE_CONTEXT" get pv -o name 2>/dev/null)" ] && break
    sleep 5
  done

  echo "==> Deleting the '$EKS_CLUSTER' EKS cluster and its node group (about 10-15 minutes)..."
else
  echo "==> No cluster, but an earlier create left eksctl's CloudFormation stacks behind. Deleting them..."
fi

# Deletes the node group and cluster, their stacks, and the IAM roles and
# OIDC provider eksctl made for them. Works on a half-created cluster too.
if ! eksctl delete cluster --name "$EKS_CLUSTER" --region "$EKS_REGION" --wait; then
  echo "warning: eksctl couldn't delete everything; deleting any remaining stacks directly." >&2
fi

# Whatever eksctl couldn't remove (e.g. a stack with no cluster behind it).
# The node group's stack depends on the cluster's, so it goes first.
for suffix in "nodegroup-$EKS_NODEGROUP" cluster addon-aws-ebs-csi-driver; do
  status="$(eks_stack_status "$suffix")"
  [ -n "$status" ] || continue
  echo "==> Deleting the leftover stack eksctl-$EKS_CLUSTER-$suffix ($status)..."
  aws cloudformation delete-stack --region "$EKS_REGION" --stack-name "eksctl-$EKS_CLUSTER-$suffix"
  if ! aws cloudformation wait stack-delete-complete --region "$EKS_REGION" --stack-name "eksctl-$EKS_CLUSTER-$suffix"; then
    echo "error: couldn't delete eksctl-$EKS_CLUSTER-$suffix. See its Events tab in the CloudFormation console (us-east-1)." >&2
    exit 1
  fi
done

kubectl config delete-context "$EKS_CONTEXT" >/dev/null 2>&1 || true
echo "==> Done. Nothing from this deployment is left running in $EKS_REGION."
