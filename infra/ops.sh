#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# AzureReUpper v1.1.0 — Operator Console (Cloud Shell / Bash)
# Usage:
#   bash infra/ops.sh status      # Live state of all 8 Function Apps + 60-day spend ledger
#   bash infra/ops.sh off         # Pause all 7 worker apps (add --all to stop controller too)
#   bash infra/ops.sh on          # Start controller + all 7 worker apps
#   bash infra/ops.sh kickstart   # Trigger immediate execution tick on all 7 workers
#   bash infra/ops.sh enforce     # Run immediate [$1.03, $1.10] budget enforcement check
#   bash infra/ops.sh report      # Generate & email immediate Daily Status Report
# ============================================================================

CMD="${1:-status}"
FLAG="${2:-}"
PREFIX="${AZUREREUPPER_RESOURCE_PREFIX:-azurereupper}"
CTRL_RG="rg-${PREFIX}-ctrl"
CTRL_APP="func-${PREFIX}-ctrl"
WORKERS=("wf01" "wf02" "wf03" "wf04" "wf05" "wf06" "wf07")

get_ctrl_endpoint() {
  local host key
  host="$(az functionapp show -g "${CTRL_RG}" -n "${CTRL_APP}" --query defaultHostName -o tsv)"
  key="$(az functionapp keys list -g "${CTRL_RG}" -n "${CTRL_APP}" --query masterKey -o tsv)"
  echo "https://${host}|${key}"
}

case "${CMD}" in
  status)
    echo "==> Azure Compute Host States:"
    for s in ctrl "${WORKERS[@]}"; do
      STATE="$(az functionapp show -g "rg-${PREFIX}-${s}" -n "func-${PREFIX}-${s}" --query state -o tsv 2>/dev/null || echo "NotFound")"
      printf "    %-26s : %s\n" "func-${PREFIX}-${s}" "${STATE}"
    done
    echo ""
    echo "==> Live 60-Day Campaign & 7-Workflow Spend Ledger:"
    IFS='|' read -r BASE_URL KEY <<< "$(get_ctrl_endpoint)"
    RAW_JSON="$(curl -fsSL "${BASE_URL}/api/control/status?code=${KEY}" 2>/dev/null || echo "{}")"
    python3 - "${RAW_JSON}" <<'PY'
import json, sys
raw = sys.argv[1]
try:
    r = json.loads(raw)
except Exception:
    print("Controller warming up — retry in 15 seconds.")
    sys.exit(0)
if not r or "workflows" not in r:
    print("Controller warming up — retry in 15 seconds.")
    sys.exit(0)

print(f"    Campaign Day       : Day {r.get('campaignDay')} of {r.get('targetCampaignDays')} (Streak: {r.get('activeStreakDays')}d)")
print(f"    Daily Target Band  : ${r.get('dailyTargetFloorUsd', 1.03):.2f} Floor — ${r.get('dailyHardLimitUsd', 1.10):.2f} Hard Cap / workflow")
print(f"    Today Total Spend  : ${r.get('totalDailySpendUsd', 0):.4f} USD")
print(f"    Cumulative Spend   : ${r.get('cumulativeTotalSpendUsd', 0):.4f} / ${r.get('globalCapUsd', 480):.2f} USD (Projected 60d: ${r.get('projected60DaySpendUsd', 0):.2f})")
print("")
print(f"    {'WORKFLOW':<32} {'STATUS':<22} {'RUNS':>5} {'ORG':>7} {'EST USD':>10} {'ACT USD':>10} {'EFFECTIVE':>10}")
print("    " + "-" * 102)
for w in r.get("workflows", []):
    print(f"    {w['workflowId']:<32} {w['status']:<22} {w['runsCount']:>5} {w['itemsOrganized']:>7} ${w['estimatedSpendUsd']:>9.4f} ${w['actualReportedSpendUsd']:>9.4f} ${w['effectiveSpendUsd']:>9.4f}")
PY
    ;;

  off|stop)
    echo "==> Stopping all 7 autonomous worker Function Apps..."
    for s in "${WORKERS[@]}"; do
      echo "    Stopping func-${PREFIX}-${s} ..."
      az functionapp stop -g "rg-${PREFIX}-${s}" -n "func-${PREFIX}-${s}"
    done
    if [[ "${FLAG}" == "--all" ]]; then
      echo "    Stopping controller ${CTRL_APP} ..."
      az functionapp stop -g "${CTRL_RG}" -n "${CTRL_APP}"
    else
      echo "    (Controller ${CTRL_APP} left running so status/dawn-rearm stays reachable; pass '--all' to stop controller too.)"
    fi
    echo "==> Done."
    ;;

  on|start)
    echo "==> Starting Controller and all 7 worker Function Apps..."
    for s in ctrl "${WORKERS[@]}"; do
      echo "    Starting func-${PREFIX}-${s} ..."
      az functionapp start -g "rg-${PREFIX}-${s}" -n "func-${PREFIX}-${s}"
    done
    echo "==> All 8 Function Apps are Running."
    ;;

  kickstart)
    echo "==> Triggering immediate parallel execution ticks across all 7 workflows..."
    for s in "${WORKERS[@]}"; do
      RG="rg-${PREFIX}-${s}"
      APP="func-${PREFIX}-${s}"
      HOST="$(az functionapp show -g "${RG}" -n "${APP}" --query defaultHostName -o tsv)"
      WKEY="$(az functionapp keys list -g "${RG}" -n "${APP}" --query masterKey -o tsv)"
      echo "    Dispatching async tick to ${APP} ..."
      nohup curl -fsSL -X POST "https://${HOST}/api/tick?code=${WKEY}" >/dev/null 2>&1 &
    done
    echo "==> Dispatched! Run 'bash infra/ops.sh status' in ~60-90 seconds to watch daily spend climb toward \$1.03."
    ;;

  enforce)
    echo "==> Running immediate budget enforcement check..."
    IFS='|' read -r BASE_URL KEY <<< "$(get_ctrl_endpoint)"
    curl -fsSL -X POST "${BASE_URL}/api/control/enforce?code=${KEY}" | python3 -m json.tool
    ;;

  report)
    echo "==> Generating and dispatching Daily Status Report now..."
    IFS='|' read -r BASE_URL KEY <<< "$(get_ctrl_endpoint)"
    curl -fsSL -X POST "${BASE_URL}/api/control/report?code=${KEY}" | python3 -m json.tool
    ;;

  *)
    echo "Usage: bash infra/ops.sh {status|on|off [--all]|kickstart|enforce|report}" >&2
    exit 1
    ;;
esac
