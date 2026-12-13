#!/usr/bin/env bash
# One-command deploy for a self-hosted Node production host (Goal 7/7).
# Usage: scripts/ops/deploy.sh [git-ref]   (default: origin/main)
# Records the deployed SHA to .deploy/last-good.sha on success so
# rollback.sh can return to it. Requires: git, node 22+, npm.
# Restart mechanism: pm2 process "mediclarity" if pm2 exists, else a
# systemd unit "mediclarity" if systemctl knows it, else prints the
# exact manual restart step and exits 2 (never fakes a deploy).
set -euo pipefail
cd "$(dirname "$0")/../.."

REF="${1:-origin/main}"
echo "deploy: fetching $REF"
git fetch origin --tags --quiet
git checkout --quiet "$REF"
SHA="$(git rev-parse HEAD)"
echo "deploy: building $SHA"
npm ci --legacy-peer-deps --no-audit --no-fund
npm run build

restart() {
  if command -v pm2 >/dev/null 2>&1 && pm2 describe mediclarity >/dev/null 2>&1; then
    pm2 restart mediclarity --update-env
    pm2 save >/dev/null 2>&1 || true
    return 0
  fi
  if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files mediclarity.service --no-legend 2>/dev/null | grep -q mediclarity; then
    sudo systemctl restart mediclarity
    return 0
  fi
  return 1
}

if restart; then
  # Record last-good only after the health endpoint answers (SysDesign
  # final minor): a process that starts but 500s must not become the
  # rollback target.
  PORT="${PORT:-3000}"
  healthy=""
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
      healthy="yes"
      break
    fi
    sleep 2
  done
  if [ -z "$healthy" ]; then
    echo "deploy: $SHA started but /api/health did not answer on port $PORT; NOT recording last-good." >&2
    exit 2
  fi
  mkdir -p .deploy
  printf '%s\n' "$SHA" > .deploy/last-good.sha
  echo "deploy: $SHA live and healthy (recorded in .deploy/last-good.sha)"
else
  echo "deploy: build succeeded for $SHA but no known process manager found." >&2
  echo "deploy: restart the app server yourself, then record:" >&2
  echo "deploy:   mkdir -p .deploy && echo $SHA > .deploy/last-good.sha" >&2
  exit 2
fi
