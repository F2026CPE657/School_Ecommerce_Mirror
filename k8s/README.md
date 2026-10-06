# Local Kubernetes Deployment (kind)

Runs all six containers (gateway, auth, product-search, cart, checkout, and the Postgres database) in a Kubernetes cluster on your own laptop, using [kind](https://kind.sigs.k8s.io/) ("Kubernetes IN Docker"). kind runs the cluster's node as a Docker container, and the pods run inside it.

This is a step up from `npm run integrate` (Docker Compose): the same images, but deployed the way a real cluster runs them, with Deployments, Services, probes, and so on.

## Prerequisites

Everything runs from **your laptop's terminal: Git Bash on Windows** (it comes with Git for Windows), or a normal terminal on macOS/Linux. Not from the dev container.

- **Docker Desktop**, running. The cluster uses about 1.3 GB of its memory on top of anything else you have running (`npm run integrate`, the dev container). If things are slow or pods get killed, give Docker more memory.
- **kind**: on Windows `winget install Kubernetes.kind`; on macOS `brew install kind`. Then **open a new terminal** so it's on your PATH, and check it with `kind version`.
- **kubectl**: Docker Desktop already includes it (`kubectl version --client`). Otherwise `winget install Kubernetes.kubectl` / `brew install kubectl`.

The first `up.sh` downloads kind's node image (about 1.3 GB), so expect it to take a few minutes.

## Quick Start

From the repo root:

| Command | What it does |
|---|---|
| `bash k8s/up.sh` | Creates the cluster if needed, builds and loads all six images, deploys them, resets the database, waits until everything is ready, and prints the status. Re-run it after code changes. |
| `bash k8s/up.sh --keep-db` | The same, but keeps the database's current data. |
| `bash k8s/status.sh` | Shows the pods, and every service's health as seen by the gateway. |
| `bash k8s/reset-db.sh` | Empties the database and re-runs `.devcontainer/initdb.sql`, without redeploying. |
| `bash k8s/down.sh` | Deletes the cluster and everything in it, including the database's data. |

While it's up, the gateway is at **http://localhost:8081** (try `curl http://localhost:8081/health/services`). The other services are only reachable inside the cluster, like in production.

**Integration tests (optional):** with the cluster up, run this from the **dev container**:

```sh
GATEWAY_URL=http://host.docker.internal:8081 npm run test:integration
```

## What's in This Folder

| File | Kubernetes concept |
|---|---|
| `kind-config.yaml` | The cluster itself: one node, with port 8081 on the laptop mapped to the gateway. kind only reads it when creating the cluster. |
| `kustomization.yaml` | The list of everything to deploy. `kubectl apply -k k8s` applies it all into the `ecommerce` namespace. [Kustomize](https://kustomize.io/) is built into kubectl. |
| `namespace.yaml` | The `ecommerce` namespace: keeps our resources apart from kind's own. |
| `database.yaml` | **ConfigMap** + **Secret** (connection settings as `PG*` env vars), a headless **Service** (`postgres`), and a **StatefulSet** with a **PersistentVolumeClaim** for the data. |
| `gateway.yaml` | A **Deployment** (keeps the pod running) and a **NodePort Service** (reachable from outside the cluster). Its comments explain probes, resources, and the security settings. |
| `auth.yaml`, `product-search.yaml`, `cart.yaml`, `checkout.yaml` | The same pattern with a plain (**ClusterIP**) Service: reachable only inside the cluster, at `http://<name>:3000`. |
| `up.sh`, `down.sh`, `status.sh`, `reset-db.sh`, `lib.sh` | The scripts above; `lib.sh` holds their shared settings. |

How a request gets through:

```
laptop :8081 ──> kind node :30080 ──> Service "gateway" ──> gateway pod
                                                              │  http://auth:3000, http://cart:3000, ...
                                                              ▼
                                         Service "auth" ──> auth pod ──> Service "postgres" ──> postgres-0
```

**Images:** the cluster can't see your Docker images directly. `up.sh` builds them (tagged `ecommerce/<name>:kind`), then copies them into the node with `kind load docker-image`. The manifests use `imagePullPolicy: Never`, so a missing image shows up as `ErrImageNeverPull` instead of a confusing failed download from Docker Hub. Because the tag never changes, `up.sh` runs `kubectl rollout restart` to make the pods use the new images.

**Probes:** Kubernetes ignores the Dockerfile's `HEALTHCHECK`. Each service has a **readiness probe** on `/ready` (can it reach the database? If not, its Service stops sending it traffic) and a **liveness probe** on `/health` (is the process alive? If not, restart it).

## Poking Around

`kind create cluster` makes this cluster kubectl's current context, so these work as-is. Add `-n ecommerce`, or set it as the default once with `kubectl config set-context --current --namespace ecommerce`.

```sh
kubectl get pods -n ecommerce                          # what's running
kubectl get all -n ecommerce                           # pods, deployments, services, ...
kubectl describe pod -n ecommerce <pod-name>           # details + recent events (why a pod is stuck)
kubectl logs -n ecommerce deploy/auth                  # a service's logs (add -f to follow)
kubectl exec -it -n ecommerce postgres-0 -- psql -U devuser -d devdb    # SQL shell
kubectl port-forward -n ecommerce svc/auth 3001:3000   # reach auth at localhost:3001 temporarily
```

A good experiment: `kubectl delete pod -n ecommerce -l app=cart`, then watch `kubectl get pods -n ecommerce -w` as the Deployment replaces it.

## Troubleshooting

- **`x509: certificate signed by unknown authority`** from kubectl: antivirus HTTPS scanning (seen with Norton's Web Shield) is intercepting kubectl's connection to the cluster, even on `127.0.0.1`. Exclude `kubectl.exe` (or `127.0.0.1`) from encrypted-connection scanning in the antivirus settings. Don't use `--insecure-skip-tls-verify` to work around it.
- **`'kind' not found on PATH`** right after installing: open a new terminal.
- **Pods stuck in `ErrImageNeverPull`**: the images weren't loaded. Re-run `bash k8s/up.sh`.
- **A pod in `CrashLoopBackOff` or not ready**: `kubectl logs -n ecommerce <pod> --previous` shows why the last attempt died, and `kubectl describe pod ...` shows events (e.g. `OOMKilled`, failing probes).
- **Port 8081 is already in use**: change `hostPort` in `kind-config.yaml` (and `GATEWAY_URL` in `lib.sh`), then `bash k8s/down.sh && bash k8s/up.sh`.
- **Changed `kind-config.yaml` and nothing happened**: it's only read when the cluster is created. Recreate it as above.

## Changing It Later

- **Keeping data across `down.sh`:** the database lives in a PersistentVolumeClaim inside the node, so it survives redeploys (with `--keep-db`) but not deleting the cluster. To keep it, mount a laptop folder into the node (`extraMounts` in `kind-config.yaml`) and back the volume with it.
- **Running from the dev container:** the YAML doesn't change. kubectl in the dev container can't reach the cluster at `127.0.0.1`, so `lib.sh` would need to connect the dev container to kind's Docker network and use `kind export kubeconfig --internal`.
- **GitLab CI and the Container Registry:** once the registry is enabled, CI can build and push the images, and a Kustomize *overlay* can point these same manifests at the registry's images, with a real tag and `imagePullPolicy: IfNotPresent`.
