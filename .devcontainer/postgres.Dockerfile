# Postgres with initdb.sql baked in, so first-boot initialization works no
# matter where `docker compose` runs from. initdb.sql does database-level
# setup only (extensions, settings); every table is created by the owning
# service's migrations, which the services apply when they start (and npm run
# db:migrate / db:reset apply on demand).
#
# This used to be a bind mount (./initdb.sql:/docker-entrypoint-initdb.d/...),
# but the db:* scripts run compose from INSIDE the dev container, where the
# relative path resolves to /workspace/.devcontainer/initdb.sql. The host
# Docker daemon then looks for that path on the host, doesn't find it, and
# silently mounts an empty directory instead. Copying the file into the image
# avoids host paths entirely: the build context is streamed from wherever the
# compose CLI runs.
FROM postgres:16-alpine

# Only runs on first boot against an empty data dir (i.e. after a real volume
# wipe). npm run db:reset applies initdb.sql over the network with psql, then
# the migrations, and does not depend on this.
#
# The db:* / integrate scripts deliberately don't rebuild this image (see
# scripts/lib.sh), so after editing initdb.sql, "Rebuild Container" to update
# the baked-in copy.
COPY initdb.sql /docker-entrypoint-initdb.d/init.sql
