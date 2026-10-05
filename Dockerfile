# One image per service, all built from this file:
#   docker build --build-arg SERVICE=auth -t ecommerce/auth .
# SERVICE is a folder name under services/ (gateway, auth, product-search,
# cart, checkout). The build context is the repo root, since every service
# also needs packages/shared and the root lockfile.

ARG NODE_IMAGE=node:24-alpine

# --- manifests: just the package.json files and the lockfile ------------------
# Copying only these into the deps stage means `npm ci` is re-run when
# dependencies change, not on every source edit (BuildKit caches by content).
FROM ${NODE_IMAGE} AS manifests
WORKDIR /app
COPY . .
RUN find . -type f ! -name package.json ! -name package-lock.json -delete \
 && find . -type d -empty -delete

# --- deps: production dependencies for SERVICE only ---------------------------
FROM ${NODE_IMAGE} AS deps
ARG SERVICE
RUN test -n "$SERVICE" || (echo "error: pass --build-arg SERVICE=<name>" >&2 && exit 1)
WORKDIR /app
COPY --from=manifests /app ./
RUN npm ci --omit=dev --workspace="@ecommerce/${SERVICE}"

# --- runtime ------------------------------------------------------------------
FROM ${NODE_IMAGE}
ARG SERVICE
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY packages/shared ./packages/shared
COPY services/${SERVICE} ./services/${SERVICE}

# Node 24 runs the TypeScript source directly (type stripping), same as in the
# dev container, so there's no build step.
WORKDIR /app/services/${SERVICE}
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s \
  CMD wget -qO- "http://localhost:${PORT}/health" >/dev/null || exit 1
CMD ["node", "src/server.ts"]
