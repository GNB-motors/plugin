#!/bin/bash
set -e

cd "$(dirname "$0")"
source .env 2>/dev/null || true

RUN_ID=$(date +%Y%m%d-%H%M%S)
export RUN_ID

echo "========================================"
echo "FleetEdge Comparison Harness — Run $RUN_ID"
echo "========================================"

if [ ! -f artifacts/token.json ]; then
  echo "[run] No token found. Running login..."
  node login.js
elif [ -n "$FORCE_LOGIN" ]; then
  echo "[run] FORCE_LOGIN set. Re-logging..."
  node login.js
else
  echo "[run] Using existing token. Set FORCE_LOGIN=1 to re-authenticate."
fi

echo ""
echo "[run] Collecting Pull API snapshots..."
node pull-snapshots.js

echo ""
echo "[run] Running comparison..."
node compare.js

echo ""
echo "[run] Generating report..."
node report.js

echo ""
echo "========================================"
echo "Run $RUN_ID complete."
echo "Check comparison_runs collection for summary."
echo "========================================"
