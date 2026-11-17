# Local Kubernetes Deployment (kind)

Runs all seven containers (gateway, auth, product-search, cart, checkout, web, and the Postgres database) in a Kubernetes cluster on your own laptop, using [kind](https://kind.sigs.k8s.io/) ("Kubernetes IN Docker"). kind runs the cluster's node as a Docker container, and the pods run inside it.

This is a step up from `npm run integrate` (Docker Compose): the same images, but deployed the way a real cluster runs them, with Deployments, Services, probes, and so on.

## Prerequisites

Everything runs from **your laptop's terminal: Git Bash on Windows** (it comes with Git for Windows), or a normal terminal on macOS/Linux. Not from the dev container.

- **Docker Desktop**, running. The cluster uses about 1.4 GB of its memory on top of anything else you have running (`npm run integrate`, the dev container). If things are slow or pods get killed, give Docker more memory.
- **kind**: on Windows `winget install Kubernetes.kind`; on macOS `brew install kind`. Then **open a new terminal** so it's on your PATH, and check it with `kind version`.
- **kubectl**: Docker Desktop already includes it (`kubectl version --client`). Otherwise `winget install Kubernetes.kubectl` / `brew install kubectl`.
- **openssl**: generates the cluster's secrets. Git Bash and macOS include it (`openssl version`).

The first `up.sh` downloads kind's node image (about 1.3 GB), so expect it to take a few minutes.

## Quick Start

From the repo root:

| Command | What it does |
|---|---|
| `bash k8s/up.sh` | Creates the cluster if needed, generates its secrets on the first deploy (see [Secrets](#secrets)), builds and loads all seven images, deploys them, resets the database, waits until everything is ready, and prints the status. Re-run it after code changes. |
| `bash k8s/up.sh --keep-db` | The same, but keeps the database's current data. |
| `bash k8s/up-ghcr.sh` | The same, but pulls the published images from GHCR instead of building. See [Running the Published Images](#running-the-published-images). |
| `bash k8s/status.sh` | Shows the pods, and every service's health as seen by the gateway. |
| `bash k8s/reset-db.sh` | Empties the database (drops the service schemas), re-runs `.devcontainer/initdb.sql` (extensions only), and restarts the services that own a schema so they re-apply their migrations; nothing is redeployed. |
| `bash k8s/down.sh` | Deletes the cluster and everything in it, including the database's data. |

While it's up, open the storefront at **http://localhost:8081**. The same gateway serves the API under **http://localhost:8081/api** (e.g. `curl 'http://localhost:8081/api/products?query=milk'`), and `curl http://localhost:8081/health/services` shows every service's health. The other services are only reachable inside the cluster, like in production.

**Integration tests (optional):** with the cluster up, run this from the **dev container**:

```sh
GATEWAY_URL=http://host.docker.internal:8081 npm run test:integration
```

## What's in This Folder

| File | Kubernetes concept |
|---|---|
| `kind-config.yaml` | The cluster itself: one node, with port 8081 on the laptop mapped to the gateway. kind only reads it when creating the cluster. |
| `base/kustomization.yaml` | The list of everything to deploy. `kubectl apply -k k8s/base` applies it all into the `ecommerce` namespace. [Kustomize](https://kustomize.io/) is built into kubectl. |
| `base/namespace.yaml` | The `ecommerce` namespace: keeps our resources apart from kind's own. |
| `base/database.yaml` | **ConfigMap** (non-secret connection settings as `PG*` env vars; the password is the generated `database-credentials` **Secret**, see [Secrets](#secrets)), a headless **Service** (`postgres`), and a **StatefulSet** with a **PersistentVolumeClaim** for the data. |
| `base/gateway.yaml` | A **Deployment** (keeps the pod running) and a **NodePort Service** (reachable from outside the cluster). Its comments explain probes, resources, and the security settings. |
| `base/auth.yaml`, `base/product-search.yaml`, `base/cart.yaml`, `base/checkout.yaml` | The same pattern with a plain (**ClusterIP**) Service: reachable only inside the cluster, at `http://<name>:3000`. |
| `base/web.yaml` | The storefront's pages, the same pattern again, but with no database settings or secrets (it serves static files only). The browser reaches it through the gateway. |
| `overlays/ghcr/kustomization.yaml` | A Kustomize **overlay**: the same manifests from `base/`, but with the images pulled from GHCR. See [Running the Published Images](#running-the-published-images). |
| `up.sh`, `up-ghcr.sh`, `down.sh`, `status.sh`, `reset-db.sh`, `lib.sh` | The scripts above; `lib.sh` holds their shared settings. |
| `eks-cluster.yaml`, `overlays/eks/`, `up-eks.sh`, `down-eks.sh`, `allow-ips-eks.sh` | The same deployment on AWS EKS. See [Deploying to AWS EKS](#deploying-to-aws-eks). |

How a request gets through:

```
laptop :8081 ──> kind node :30080 ──> Service "gateway" ──> gateway pod
                                                              │
                         /api/auth/login (sent as /auth/login) │ /, /assets/... (pages, sent unchanged)
                                              ▼                ▼
               Service "auth" ──> auth pod      Service "web" ──> web pod
                                    │
                                    ▼
               Service "postgres" ──> postgres-0
```

**Images:** the cluster can't see your Docker images directly. `up.sh` builds them (tagged `ecommerce/<name>:kind`), then copies them into the node with `kind load docker-image`. The manifests use `imagePullPolicy: Never`, so a missing image shows up as `ErrImageNeverPull` instead of a confusing failed download from Docker Hub. Because the tag never changes, `up.sh` runs `kubectl rollout restart` to make the pods use the new images.

## Secrets

No secret is committed to git (SDD §2.3). On the first deploy to a cluster, `up.sh` and `up-ghcr.sh` (`ensure_secrets` in `lib.sh`) generate three **Secrets** with `openssl` and create them by piping the manifest to `kubectl create -f -`, so the values never appear in the process list or on disk:

| Secret | Keys | Given to |
|---|---|---|
| `database-credentials` | `PGPASSWORD` (random) | Postgres and every service |
| `service-keys` | `JWT_PUBLIC_KEY`, `INTERNAL_API_KEY` (random) | auth, product-search, cart, checkout |
| `auth-signing-key` | `JWT_PRIVATE_KEY` (a fresh RSA key pair's private half) | auth only |

**Choosing the values:** any of `PGPASSWORD`, `JWT_PRIVATE_KEY` + `JWT_PUBLIC_KEY` (both or neither), or `INTERNAL_API_KEY` set in your shell when a Secret is created is used instead of a random value.

Later runs keep them, since the database volume and any issued tokens depend on them; `down.sh` deletes the cluster and the secrets with it. To rotate the keys: `kubectl delete secret service-keys auth-signing-key -n ecommerce`, then re-run `up.sh` (everyone has to log in again). The deployments also set the service URLs the services call each other by: `PRODUCT_SEARCH_URL` (cart), `AUTH_URL` and `CART_URL` (checkout), and all four plus `WEB_URL` (the storefront's pages) on the gateway, which also gets its per-IP rate limit on `/api` requests (`RATE_LIMIT_MAX` 100 per `RATE_LIMIT_WINDOW_MS` 60000; page requests aren't counted) and no database settings (it has no database; its `/ready` checks only itself). Auth gets `TRUST_PROXY=uniquelocal`, so its per-IP login lockout uses the client IP the gateway appends to `X-Forwarded-For`. The gateway serves plain HTTP here; it terminates TLS 1.2+ when `TLS_CERT_PATH`/`TLS_KEY_PATH` point at a mounted certificate (see the root README). Each service that owns a schema also gets its connection string (`AUTH_DB_URL`, `SEARCH_DB_URL`, `CART_DB_URL`, `CHECKOUT_DB_URL`), built from the `PG*` settings; it sets `search_path` to its schema (auth, search, cart, checkout) and applies its own migrations when it starts.

**Probes:** Kubernetes ignores the Dockerfile's `HEALTHCHECK`. Each service has a **readiness probe** on `/ready` (can it reach the database? If not, its Service stops sending it traffic) and a **liveness probe** on `/health` (is the process alive? If not, restart it).

## Running the Published Images

`up.sh` builds the images from your local code. To run the images that the **Publish images** GitHub workflow pushed to GHCR (`ghcr.io/f2026cpe657/ecommerce-*`) instead:

```sh
bash k8s/up-ghcr.sh             # or --keep-db, as with up.sh
```

It deploys `overlays/ghcr`, which is `base/` with each image pointed at GHCR and `imagePullPolicy: Always`. Re-run it to pick up newly published images: it restarts the pods, and each one re-checks the registry, downloading only what changed. `status.sh`, `reset-db.sh`, and `down.sh` work the same either way. Running `up.sh` afterwards switches back to locally built images. Every image in the overlay must have been published at least once: the `ecommerce-web` package appears after the workflow's first run that includes `web` (choose `all` or `web`); until then the web pod shows `ImagePullBackOff` with `not found`.

**Pinning a version:** every image pulls `latest` by default. To run a specific build, change that image's `newTag` in `overlays/ghcr/kustomization.yaml` to the build's 8-character short SHA, which the workflow pushes alongside `latest`.

### The pull secret (one time per cluster)

The packages are private, so the cluster has to log in to pull them. It uses a Kubernetes **Secret** named `ghcr-pull`, which every pod in the overlay references (`imagePullSecrets`). It holds your token, so it's never committed: `up-ghcr.sh` creates it the first time it runs on a cluster.

1. **Create a token.** On GitHub, go to *Settings → Developer settings → Personal access tokens → Tokens (classic)* and generate one with only the **`read:packages`** scope. GHCR only accepts classic tokens. If the F2026CPE657 organization uses SSO, also click *Configure SSO* next to the token and authorize it for the organization.
2. **Make sure you can see the packages.** Each package (on the organization's *Packages* tab) needs to give you, or a team you're in, at least read access. Packages pushed by the workflow inherit access from the repository, so anyone with read access to the repo is normally covered.
3. **Run `bash k8s/up-ghcr.sh`.** It asks for your GitHub username and the token, or reads them from the `GHCR_USER` and `GHCR_TOKEN` environment variables.

`down.sh` deletes the cluster and the secret with it, so the next `up-ghcr.sh` asks again. To replace the token without recreating the cluster:

```sh
kubectl delete secret ghcr-pull -n ecommerce
bash k8s/up-ghcr.sh --keep-db
```

## Deploying to AWS EKS

The same GHCR images, hosted on AWS EKS with a public URL. **It costs about $0.22/hour while the cluster exists** (the EKS control plane, one c7i-flex.large node, a load balancer, and small EBS volumes). On the AWS Free plan that comes out of the account's credits, so run it only while you need it: `down-eks.sh` when you're done, `up-eks.sh` (about 20 minutes) to bring it back. A few hours a week costs a few dollars a month.

| Command | What it does |
|---|---|
| `bash k8s/up-eks.sh` | Creates the cluster from `eks-cluster.yaml` if needed (15-20 minutes the first time), makes sure it has a Ready node and the EBS storage add-on (creating the node group if an interrupted create skipped it), creates the secrets and the `ghcr-pull` secret on the first deploy, deploys `overlays/eks`, waits for the load balancer, and prints the public URL and status. Re-run it to pick up newly published images. Keeps the database's data. Only this computer's public IP can reach the load balancer, unless you've set another list with `allow-ips-eks.sh` (kept) or pass `--open`. |
| `bash k8s/up-eks.sh --reset-db` | The same, but empties the database first. |
| `bash k8s/allow-ips-eks.sh [IP\|CIDR ...]` | Limits the load balancer to this computer's public IP, or to the given IPv4 addresses/CIDRs (a bare address means `/32`; `--me` adds this computer to the list). Each run replaces the list. `--open` allows everyone again, `--show` prints the current rules. See [Restricting who can reach it](#restricting-who-can-reach-it). |
| `bash k8s/down-eks.sh` | Asks first, then deletes the namespace (so the load balancer and EBS volume are deleted too) and then the cluster. Also cleans up a create that failed or was interrupted (a cluster without nodes, or CloudFormation stacks without a cluster). |

**Prerequisites:** `aws` (AWS CLI v2) with working credentials (`aws configure`; check with `aws sts get-caller-identity`), `eksctl`, `kubectl`, `openssl`, and `curl`, run from Git Bash. The IAM user needs permission to create EKS clusters (the simplest is `AdministratorAccess` on a class account; eksctl's docs list a minimum set). You also need a GHCR token, as in [The pull secret](#the-pull-secret-one-time-per-cluster).

**How it differs from kind:**

- **`eks-cluster.yaml`** (read by eksctl, like `kind-config.yaml` is by kind): the cluster's name, region, and node group name (`up-eks.sh` and `down-eks.sh` read them from here), one x86 `c7i-flex.large` node, and the EBS CSI driver add-on, which provides storage for Postgres's volume. The node type has to be free-tier eligible on a Free plan account, x86 (the published images are amd64), and at least `.large` (EKS fits only 4 pods on a `.micro` and 11 on a `.small`). Its comments list the alternatives and the command that shows which types the account can launch. Changing it only affects a new node group, so recreate the cluster afterwards.
- **`overlays/eks/`**: `overlays/ghcr` plus a default `gp3` **StorageClass** (new EKS clusters have none, so the database's claim would stay `Pending`), and the gateway's Service changed to **`LoadBalancer`** on port 80, which makes AWS create a public load balancer for it.
- **The kubectl context** is `eks-ecommerce` (`aws eks update-kubeconfig --alias`), not `kind-ecommerce`. `status.sh` and `reset-db.sh` only work on kind; on EKS add `--context eks-ecommerce` to the commands in [Poking Around](#poking-around).

**Restricting who can reach it:** `up-eks.sh` limits the load balancer to the public IP of the computer running it, unless it already has a list of allowed addresses (the list survives re-runs) or you pass `--open`. To change the list, use `allow-ips-eks.sh`, which sets the gateway Service's `spec.loadBalancerSourceRanges`, and Kubernetes' AWS cloud provider rewrites the inbound rules of the load balancer's security group to match (on every listener port). That group belongs to the cloud provider, so edits made in the AWS console or with `aws ec2` are undone the next time it syncs the Service; use the script instead. The setting survives re-running `up-eks.sh`, but `down-eks.sh` deletes it along with the Service, so run the script again after recreating the cluster. Home IP addresses change now and then: if the site stops answering, re-run it.

**Troubleshooting:**

- **`AlreadyExistsException: Stack [eksctl-ecommerce-cluster] already exists`**, or **every pod `Pending` with `no nodes available to schedule pods`**: an earlier create failed or was interrupted (Ctrl+C stops eksctl, but CloudFormation carries on without it, and the node group is never created). `up-eks.sh` now detects both and says what to do; `bash k8s/down-eks.sh` cleans up either, then re-run `up-eks.sh`.
- **The node group is `CREATE_FAILED`**: usually an instance type the account can't launch (Free plan accounts only get free-tier eligible types). Change `instanceType` in `eks-cluster.yaml`, then `bash k8s/down-eks.sh && bash k8s/up-eks.sh`.
- **`x509: certificate signed by unknown authority`** from kubectl or `SSL validation failed` from aws: antivirus HTTPS scanning, as in [Troubleshooting](#troubleshooting). Exclude the `kubectl.exe` and `aws.exe` you use (`which -a kubectl aws`) from encrypted-connection scanning.
- **Postgres stuck in `Pending`**: `kubectl describe pvc -n ecommerce --context eks-ecommerce`. Check that the EBS add-on is `ACTIVE` (`eksctl get addon --cluster ecommerce --region us-east-1`) and that `gp3` is the default (`kubectl get storageclass --context eks-ecommerce`).
- **`up-eks.sh` says the gateway isn't answering**: a new load balancer can take up to ~10 minutes. Windows also caches the failed DNS lookups from the first few minutes, so if the URL works in a browser but not in the script, run `ipconfig /flushdns` and re-run `up-eks.sh`.
- **Pods in `ImagePullBackOff`**: the same as with kind (see [Troubleshooting](#troubleshooting)). To replace the token: `kubectl delete secret ghcr-pull -n ecommerce --context eks-ecommerce`, then re-run `up-eks.sh`.
- **No HTTPS**: the load balancer serves plain HTTP. HTTPS needs a domain and a certificate (ACM with the AWS Load Balancer Controller, or one mounted into the gateway).

## Poking Around

`kind create cluster` makes this cluster kubectl's current context, so these work as-is. Add `-n ecommerce`, or set it as the default once with `kubectl config set-context --current --namespace ecommerce`.

```sh
kubectl get pods -n ecommerce                          # what's running
kubectl get all -n ecommerce                           # pods, deployments, services, ...
kubectl describe pod -n ecommerce <pod-name>           # details + recent events (why a pod is stuck)
kubectl logs -n ecommerce deploy/auth                  # a service's logs (add -f to follow)
kubectl exec -it -n ecommerce postgres-0 -- sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'    # SQL shell
kubectl port-forward -n ecommerce svc/auth 3001:3000   # reach auth at localhost:3001 temporarily
```

A good experiment: `kubectl delete pod -n ecommerce -l app=cart`, then watch `kubectl get pods -n ecommerce -w` as the Deployment replaces it.

## Troubleshooting

- **`x509: certificate signed by unknown authority`** from kubectl: antivirus HTTPS scanning (seen with Norton's Web Shield) is intercepting kubectl's connection to the cluster, even on `127.0.0.1`. Exclude `kubectl.exe` (or `127.0.0.1`) from encrypted-connection scanning in the antivirus settings. Don't use `--insecure-skip-tls-verify` to work around it.
- **`'kind' not found on PATH`** right after installing: open a new terminal.
- **Pods stuck in `ErrImageNeverPull`**: the images weren't loaded. Re-run `bash k8s/up.sh`.
- **Pods stuck in `ImagePullBackOff` or `ErrImagePull`** (with `up-ghcr.sh`): `kubectl describe pod -n ecommerce <pod>` shows why. `401`, `403`, or `denied` means the `ghcr-pull` secret's token is wrong, expired, missing `read:packages`, or not SSO-authorized; replace it as described in [The pull secret](#the-pull-secret-one-time-per-cluster). `not found` means that tag doesn't exist; check `newTag` in `overlays/ghcr/kustomization.yaml`.
- **A pod in `CrashLoopBackOff` or not ready**: `kubectl logs -n ecommerce <pod> --previous` shows why the last attempt died, and `kubectl describe pod ...` shows events (e.g. `OOMKilled`, failing probes). A service that logs `... is not set` is missing a secret: re-run `up.sh`, which creates any missing ones.
- **Pods stuck in `CreateContainerConfigError`**: a Secret they reference doesn't exist (`kubectl describe pod` names it). Re-run `up.sh` or `up-ghcr.sh`.
- **Port 8081 is already in use**: change `hostPort` in `kind-config.yaml` (and `GATEWAY_URL` in `lib.sh`), then `bash k8s/down.sh && bash k8s/up.sh`.
- **Changed `kind-config.yaml` and nothing happened**: it's only read when the cluster is created. Recreate it as above.

## Changing It Later

- **Keeping data across `down.sh`:** the database lives in a PersistentVolumeClaim inside the node, so it survives redeploys (with `--keep-db`) but not deleting the cluster. To keep it, mount a laptop folder into the node (`extraMounts` in `kind-config.yaml`) and back the volume with it.
- **Running from the dev container:** the YAML doesn't change. kubectl in the dev container can't reach the cluster at `127.0.0.1`, so `lib.sh` would need to connect the dev container to kind's Docker network and use `kind export kubeconfig --internal`.
- **GitLab CI and the Container Registry:** once the registry is enabled, CI can build and push the images, and a Kustomize *overlay* can point these same manifests at the registry's images, with a real tag and `imagePullPolicy: IfNotPresent`.
