# Postgres with initdb.sql baked in, for the kind cluster (k8s/up.sh) and the
# published database image. initdb.sql does database-level setup only
# (extensions, settings); every table is created by the owning service's
# migrations, which the services apply when they start.
#
# The dev container does not use this image (see the note on "postgres" in
# docker-compose.yml): it runs the stock postgres:16-alpine, and setup.sh,
# db:reset, and integrate apply initdb.sql over the network with psql.
FROM postgres:16-alpine

# Only runs on first boot against an empty data dir.
COPY initdb.sql /docker-entrypoint-initdb.d/init.sql
