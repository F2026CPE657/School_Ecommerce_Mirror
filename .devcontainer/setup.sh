#!/usr/bin/env bash
set -e

# Generated via in-browser Gemini

echo "==> Installing PostgreSQL client..."
sudo apt-get install -y --no-install-recommends postgresql-client

echo "==> Setting permissions on node_modules..."
sudo chown -R node:node /workspace/node_modules

echo "==> Installing npm packages..."
npm install

# The storefront's browser tests (npm run test:e2e) need Chromium and the
# Linux libraries it links against (libnspr4, libnss3, ...). Chromium only,
# to keep the download small.
echo "==> Installing Playwright's Chromium and its system libraries..."
npx playwright install --with-deps chromium

echo "==> Setup complete!"
echo "==> Initializing database..."

# PGHOST, PGUSER, PGPASSWORD, and PGDATABASE come from .devcontainer/.env
# through docker-compose.yml (see .devcontainer/.env.example); nothing is
# hard-coded here.
echo "==> Waiting for PostgreSQL to be ready..."
until pg_isready -h "$PGHOST" -p 5432 -U "$PGUSER" > /dev/null 2>&1; do
  sleep 1
done

echo "==> Running database initialization script (extensions only)..."
psql -f .devcontainer/initdb.sql

# Each service's tables live in its own schema, created by its versioned
# migrations (services/*/migrations). The services apply them at startup;
# applying them here too means devdb is usable right away.
echo "==> Applying the services' schema migrations..."
npm run db:migrate

echo "==> Database initialization complete!"
