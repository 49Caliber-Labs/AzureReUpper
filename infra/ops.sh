#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# AzureReUpper v1.3.2 — Operator Console (Cloud Shell / Bash)
# Usage:
#   bash infra/ops.sh hud         # Print 1-click Live Control Deck & Floating HUD URL
#   bash infra/ops.sh status      # Live state of all 8 Function Apps + 60-day spend ledger
#   bash infra/ops.sh off         # Turn System OFF (pause all 7 worker apps; --all stops controller)
#   bash infra/ops.sh on          # Turn System ON (wake controller + selected worker apps)
#   bash infra/ops.sh kickstart   # Trigger immediate execution tick on all 7 workers
#   bash infra/ops.sh update      # Pull latest code, build, and redeploy all 8 Function Apps
#   bash infra/ops.sh enforce     # Run immediate [$1.03, $1.10] budget enforcement check
#   bash infra/ops.sh report      # Generate & email immediate Daily Status Report
# ============================================================================

CMD="${1:-status}"
FLAG="${2:-}"
PREFIX="${AZUREREUPPER_RESOURCE_PREFIX:-azurereupper}"
CTRL_RG="rg-${PREFIX}-ctrl"
CTRL_APP="func-${PREFIX}-ctrl"
WORKERS=("wf01" "wf02" "wf03" "wf04" "wf05" "wf06" "wf07")
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

get_site_prop() {
  local rg="$1"
  local app="$2"
  local prop="$3"
  az resource show \
    -g "${rg}" \
    -n "${app}" \
    --resource-type "Microsoft.Web/sites" \
    --query "properties.${prop}" \
    -o tsv 2>/dev/null || true
}

get_app_master_key() {
  local rg="$1"
  local app="$2"
  az functionapp keys list \
    -g "${rg}" \
    -n "${app}" \
    --query "masterKey || functionKeys.default" \
    -o tsv 2>/dev/null
}

get_ctrl_endpoint() {
  local host key
  host="$(get_site_prop "${CTRL_RG}" "${CTRL_APP}" "defaultHostName")"
  key="$(get_app_master_key "${CTRL_RG}" "${CTRL_APP}")"
  echo "https://${host}|${key}"
}

case "${CMD}" in
  hud)
    IFS='|' read -r BASE_URL KEY <<< "$(get_ctrl_endpoint)"
    echo ""
    echo "============================================================================"
    echo "  AzureReUpper Live Tactical FinOps Control Deck & Floating HUD"
    echo "============================================================================"
    echo "${BASE_URL}/api/hud#key=${KEY}"
    echo "============================================================================"
    echo "Paste this URL once into Launch-AzureReUpper-HUD.cmd on Windows (or click it"
    echo "directly) — you never need to open Cloud Shell again to control runners!"
    echo ""
    ;;

  status)
    echo "==> Azure Compute Host States:"
    for s in ctrl "${WORKERS[@]}"; do
      STATE="$(get_site_prop "rg-${PREFIX}-${s}" "func-${PREFIX}-${s}" "state")"
      HOST="$(get_site_prop "rg-${PREFIX}-${s}" "func-${PREFIX}-${s}" "defaultHostName")"
      printf "    %-26s : %-10s (%s)\n" "func-${PREFIX}-${s}" "${STATE:-Unknown}" "${HOST:-no-host}"
    done
    echo ""
    echo "==> Live 60-Day Campaign & 7-Workflow Spend Ledger:"
    IFS='|' read -r BASE_URL KEY <<< "$(get_ctrl_endpoint)"
    HTTP_TMP="$(mktemp)"
    HTTP_CODE="$(curl -sSL -o "${HTTP_TMP}" -w "%{http_code}" "${BASE_URL}/api/control/status?code=${KEY}" || echo "000")"
    RAW_JSON="$(cat "${HTTP_TMP}")"
    rm -f "${HTTP_TMP}"

    if [[ "${HTTP_CODE}" != "200" ]]; then
      echo "    Controller returned HTTP ${HTTP_CODE} from ${BASE_URL}/api/control/status"
      if [[ -n "${RAW_JSON}" ]]; then
        echo "    Response: ${RAW_JSON:0:400}"
      fi
      exit 0
    fi

    python3 - "${RAW_JSON}" <<'PY'
import json, sys
payload = json.loads(sys.argv[1])
r = payload.get("report") if isinstance(payload, dict) and "report" in payload else payload
print(f"    Campaign Day       : Day {r.get('campaignDay')} of {r.get('targetCampaignDays')} (Streak: {r.get('activeStreakDays')}d)")
print(f"    Daily Target Band  : ${r.get('dailyTargetFloorUsd', 1.03):.2f} Floor — ${r.get('dailyHardLimitUsd', 1.10):.2f} Hard Cap / workflow")
print(f"    Today UTC Spend    : ${r.get('totalDailySpendUsd', 0):.4f} USD ({r.get('reportDateUtc')})")
print(f"    60d Compiled Total : ${r.get('cumulativeTotalSpendUsd', 0):.4f} / ${r.get('globalCapUsd', 480):.2f} USD (Projected 60d: ${r.get('projected60DaySpendUsd', 0):.2f})")
print("")
print(f"    {'WORKFLOW':<32} {'STATUS':<22} {'RUNS':>5} {'ORG':>7} {'EST USD':>10} {'ACT USD':>10} {'EFFECTIVE':>10}")
print("    " + "-" * 102)
for w in r.get("workflows", []):
    print(f"    {w['workflowId']:<32} {w['status']:<22} {w['runsCount']:>5} {w['itemsOrganized']:>7} ${w['estimatedSpendUsd']:>9.4f} ${w['actualReportedSpendUsd']:>9.4f} ${w['effectiveSpendUsd']:>9.4f}")
PY
    ;;

  off|stop)
    echo "==> Turning System OFF (pausing all 7 autonomous worker Function Apps)..."
    IFS='|' read -r BASE_URL KEY <<< "$(get_ctrl_endpoint)"
    curl -fsSL -X POST -H "Content-Type: application/json" -d '{"mode":"pause_all"}' "${BASE_URL}/api/control/power-all?code=${KEY}" >/dev/null 2>&1 || true
    for s in "${WORKERS[@]}"; do
      echo "    Stopping func-${PREFIX}-${s} ..."
      az functionapp stop -g "rg-${PREFIX}-${s}" -n "func-${PREFIX}-${s}"
    done
    if [[ "${FLAG}" == "--all" ]]; then
      echo "    Stopping controller ${CTRL_APP} ..."
      az functionapp stop -g "${CTRL_RG}" -n "${CTRL_APP}"
    else
      echo "    (Controller ${CTRL_APP} left running so HUD & 00:05 UTC rollover stay reachable.)"
    fi
    echo "==> Done."
    ;;

  on|start)
    echo "==> Turning System ON (starting Controller and selected worker Function Apps)..."
    az functionapp start -g "${CTRL_RG}" -n "${CTRL_APP}"
    for s in "${WORKERS[@]}"; do
      echo "    Starting func-${PREFIX}-${s} ..."
      az functionapp start -g "rg-${PREFIX}-${s}" -n "func-${PREFIX}-${s}"
    done
    IFS='|' read -r BASE_URL KEY <<< "$(get_ctrl_endpoint)"
    curl -fsSL -X POST -H "Content-Type: application/json" -d '{"mode":"start_selected"}' "${BASE_URL}/api/control/power-all?code=${KEY}" >/dev/null 2>&1 || true
    echo "==> System ONLINE."
    ;;

  kickstart)
    echo "==> Triggering immediate parallel execution ticks across all 7 workflows..."
    for s in "${WORKERS[@]}"; do
      RG="rg-${PREFIX}-${s}"
      APP="func-${PREFIX}-${s}"
      HOST="$(get_site_prop "${RG}" "${APP}" "defaultHostName")"
      WKEY="$(get_app_master_key "${RG}" "${APP}")"
      if [[ -z "${HOST}" ]]; then
        echo "    WARNING: Could not resolve defaultHostName for ${APP}"
        continue
      fi
      echo "    Dispatching async tick to ${APP} (${HOST}) ..."
      nohup curl -fsSL -X POST "https://${HOST}/api/tick?code=${WKEY}" >/dev/null 2>&1 &
    done
    echo "==> Dispatched! Run 'bash infra/ops.sh status' in ~60-90 seconds to watch daily spend climb."
    ;;

  update|redeploy)
    cd "${REPO_ROOT}"
    echo "==> Updating AzureReUpper code & rebuilding Functions bundle..."
    git pull --ff-only || true
    npm ci
    npm run build
    UPDATE_ZIP="/tmp/azurereupper-functions-update.zip"
    rm -f "${UPDATE_ZIP}"
    zip -rq "${UPDATE_ZIP}" host.json package.json package-lock.json LICENSE README.md dist node_modules

    TARGETS=(
      "rg-${PREFIX}-ctrl:func-${PREFIX}-ctrl"
      "rg-${PREFIX}-wf01:func-${PREFIX}-wf01"
      "rg-${PREFIX}-wf02:func-${PREFIX}-wf02"
      "rg-${PREFIX}-wf03:func-${PREFIX}-wf03"
      "rg-${PREFIX}-wf04:func-${PREFIX}-wf04"
      "rg-${PREFIX}-wf05:func-${PREFIX}-wf05"
      "rg-${PREFIX}-wf06:func-${PREFIX}-wf06"
      "rg-${PREFIX}-wf07:func-${PREFIX}-wf07"
    )
    for entry in "${TARGETS[@]}"; do
      RG="${entry%%:*}"
      APP="${entry##*:}"
      echo "==> Deploying ${APP} in ${RG} ..."
      for attempt in 1 2 3; do
        if az functionapp deployment source config-zip \
          --resource-group "${RG}" \
          --name "${APP}" \
          --src "${UPDATE_ZIP}"; then
          break
        fi
        if [[ ${attempt} -eq 3 ]]; then
          echo "ERROR: Failed to deploy ${APP} after 3 attempts." >&2
          exit 1
        fi
        sleep 6
      done
    done
    rm -f "${UPDATE_ZIP}"
    echo "==> All 8 Azure Function Apps updated to v1.3.2!"
    bash "${SCRIPT_DIR}/ops.sh" hud || true
    ;;

  enforce)
    echo "==> Running immediate budget enforcement check..."
    IFS='|' read -r BASE_URL KEY <<< "$(get_ctrl_endpoint)"
    curl -sSL -X POST "${BASE_URL}/api/control/enforce?code=${KEY}" | python3 -m json.tool
    ;;

  report)
    echo "==> Generating and dispatching Daily Status Report now..."
    IFS='|' read -r BASE_URL KEY <<< "$(get_ctrl_endpoint)"
    curl -sSL -X POST "${BASE_URL}/api/control/report?code=${KEY}" | python3 -m json.tool
    ;;

  *)
    echo "Usage: bash infra/ops.sh {hud|status|on|off [--all]|kickstart|update|enforce|report}" >&2
    exit 1
    ;;
esac
