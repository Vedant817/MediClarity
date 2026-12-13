#!/usr/bin/env bash
# Rollback to the last successfully deployed SHA (Goal 7/7).
# Usage: scripts/ops/rollback.sh [git-ref]   (default: .deploy/last-good.sha)
set -euo pipefail
cd "$(dirname "$0")/../.."

REF="${1:-}"
if [ -z "$REF" ]; then
  if [ -f .deploy/last-good.sha ]; then
    REF="$(cat .deploy/last-good.sha)"
  else
    echo "rollback: no .deploy/last-good.sha and no ref given" >&2
    exit 2
  fi
fi

echo "rollback: to $REF"
git checkout --quiet "$REF"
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
  echo "rollback: $(git rev-parse HEAD) live"
else
  echo "rollback: build succeeded but no known process manager found; restart manually." >&2
  exit 2
fi
