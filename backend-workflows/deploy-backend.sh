#!/bin/bash
set -euo pipefail

DEPLOY_BRANCH="${DEPLOY_BRANCH:-main}"
echo "[deploy] Starting backend deployment for branch: $DEPLOY_BRANCH"

PROJECT_DIR="$HOME/main-backend"
cd "$PROJECT_DIR" || { echo "[deploy] Directory not found: $PROJECT_DIR"; exit 1; }

echo "[deploy] Pulling latest changes from $DEPLOY_BRANCH..."
if command -v flock >/dev/null 2>&1; then
  flock /tmp/deploy-git.lock git fetch origin
  flock /tmp/deploy-git.lock git checkout "$DEPLOY_BRANCH"
  flock /tmp/deploy-git.lock git pull origin "$DEPLOY_BRANCH"
else
  git fetch origin
  git checkout "$DEPLOY_BRANCH"
  git pull origin "$DEPLOY_BRANCH"
fi

echo "[deploy] Syncing node_modules (named volume can be stale vs package-lock)..."
docker compose run --rm --no-deps app npm ci --ignore-scripts

echo "[deploy] Rebuilding and restarting backend..."
docker compose up -d --build app
docker compose ps

echo "[deploy] Backend deployment successful!"
