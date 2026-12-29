#!/usr/bin/env bash
set -euo pipefail

# Default configuration (override via environment variables if needed)
PROJECT_NAME="${PROJECT_NAME:-jagAku}"
APP_DIR="${APP_DIR:-$(pwd)}"
BRANCH="${BRANCH:-$(git -C "$APP_DIR" rev-parse --abbrev-ref HEAD)}"
INSTALL_CMD="${INSTALL_CMD:-npm ci}"
BUILD_CMD="${BUILD_CMD:-npm run build}"

echo "==> Deploying ${PROJECT_NAME} (branch: ${BRANCH})..."
cd "$APP_DIR"

if ! command -v git >/dev/null 2>&1; then
  echo "Error: git is required but not installed." >&2
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "Error: npm is required but not installed." >&2
  exit 1
fi

if [ ! -f .env ]; then
  echo "Warning: .env file not found. Create one from .env.example before exposing publicly."
fi

echo "==> Pulling latest changes from origin/${BRANCH}..."
git pull --ff-only origin "$BRANCH"

echo "==> Installing dependencies..."
if [ -f package-lock.json ]; then
  if ! $INSTALL_CMD; then
    if [ "$INSTALL_CMD" = "npm ci" ]; then
      echo "==> Warning: npm ci failed (likely out-of-sync package-lock.json). Falling back to npm install..."
      npm install
    else
      exit 1
    fi
  fi
else
  npm install
fi

echo "==> Building frontend bundle..."
$BUILD_CMD

if command -v pm2 >/dev/null 2>&1; then
  if pm2 describe "$PROJECT_NAME" >/dev/null 2>&1; then
    echo "==> Restarting PM2 process: ${PROJECT_NAME}..."
    pm2 restart "$PROJECT_NAME" --update-env
  else
    echo "==> Starting new PM2 process: ${PROJECT_NAME}..."
    NODE_ENV=production pm2 start server.ts \
      --interpreter node \
      --interpreter-args "--import tsx" \
      --name "$PROJECT_NAME"
    pm2 save
  fi
else
  echo "Note: PM2 not found. Run with: NODE_ENV=production npx tsx server.ts"
fi

echo "==> Deployment complete!"
