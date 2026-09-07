#!/usr/bin/env bash
set -e

# Generated via in-browser Gemini

# Prevent interactive prompts from halting apt-get
export DEBIAN_FRONTEND=noninteractive

echo "==> Updating package lists..."
# Use quiet flags (-y -qq) and retry if apt database is temporarily locked
sudo apt-get update -y -qq || (sleep 2 && sudo apt-get update -y -qq)

echo "==> Installing PostgreSQL client..."
sudo apt-get install -y --no-install-recommends postgresql-client

echo "==> Setting permissions on node_modules..."
sudo chown -R node:node /workspace/node_modules

echo "==> Installing npm packages..."
npm install

echo "==> Setup complete!"
echo "==> Initializing database..."

echo "==> Waiting for PostgreSQL to be ready..."
until pg_isready -h postgres -p 5432 -U devuser > /dev/null 2>&1; do
  sleep 1
done

echo "==> Running database initialization script..."
PGPASSWORD=devpassword psql -h postgres -U devuser -d devdb -f .devcontainer/initdb.sql

echo "==> Database initialization complete!"
