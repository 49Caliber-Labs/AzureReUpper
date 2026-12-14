#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# AzureReUpper v1.1.0 — Quota-Aware Azure Cloud Shell Provisioner & Deployer
# Short command from ~/AzureReUpper:
#   cd ~/AzureReUpper && git pull && bash infra/deploy.sh jthreet@49caliber.com
# ============================================================================

PREFIX="azurereupper"
PREFERRED_LOCATION="eastus2"
EMAIL_TO=""
WEBHOOK_URL=""
START_DATE="$(date -u +%Y-%m-%d)"
RELEASE_TAG="v1.3.1"
DAILY_FLOOR_USD="1.03"
DAILY_SOFT_USD="1.06"
DAILY_HARD_USD="1.10"
GLOBAL_CAP_USD="480.00"
FORCED_MODEL_NAME=""
FORCED_MODEL_VERSION=""
FORCED_MODEL_SKU=""
FORCED_PLAN_SKU=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2 ;;
    --location) PREFERRED_LOCATION="$2"; shift 2 ;;
    --email) EMAIL_TO="$2"; shift 2 ;;
    --webhook) WEBHOOK_URL="$2"; shift 2 ;;
    --start-date) START_DATE="$2"; shift 2 ;;
    --tag) RELEASE_TAG="$2"; shift 2 ;;
    --daily-floor) DAILY_FLOOR_USD="$2"; shift 2 ;;
    --daily-max) DAILY_HARD_USD="$2"; shift 2 ;;
    --model) FORCED_MODEL_NAME="$2"; shift 2 ;;
    --model-version) FORCED_MODEL_VERSION="$2"; shift 2 ;;
    --model-sku) FORCED_MODEL_SKU="$2"; shift 2 ;;
    --plan-sku) FORCED_PLAN_SKU="$2"; shift 2 ;;
    *)
      if [[ -z "${EMAIL_TO}" && "$1" == *"@"* ]]; then
        EMAIL_TO="$1"
        shift
      else
        echo "Unknown parameter: $1" >&2
        exit 1
      fi
      ;;
  esac
done

SUB_ID="$(az account show --query id -o tsv)"
echo "==> Active Azure Subscription: ${SUB_ID}"
echo "==> Per-Workflow Daily Band  : \$${DAILY_FLOOR_USD} Floor — \$${DAILY_HARD_USD} Max (Global 60d Cap: \$${GLOBAL_CAP_USD})"
if [[ -n "${EMAIL_TO}" ]]; then
  echo "==> Daily Report Recipient   : ${EMAIL_TO}"
fi

# 1. Register required Azure Resource Providers & wait for core compute/storage/AI/email providers
REQUIRED_PROVIDERS=(
  "Microsoft.CloudShell"
  "Microsoft.Storage"
  "Microsoft.Web"
  "Microsoft.CognitiveServices"
  "Microsoft.Communication"
  "Microsoft.OperationalInsights"
  "Microsoft.Insights"
  "Microsoft.CostManagement"
  "Microsoft.Advisor"
  "Microsoft.ResourceGraph"
)

echo "==> Checking Azure Resource Provider registrations..."
for rp in "${REQUIRED_PROVIDERS[@]}"; do
  STATE="$(az provider show --namespace "${rp}" --query registrationState -o tsv 2>/dev/null || echo "NotRegistered")"
  if [[ "${STATE}" != "Registered" ]]; then
    echo "    Registering ${rp} (was ${STATE})..."
    az provider register --namespace "${rp}" >/dev/null 2>&1 || true
  fi
done

CORE_WAIT_PROVIDERS=("Microsoft.Storage" "Microsoft.Web" "Microsoft.CognitiveServices" "Microsoft.Communication")
for rp in "${CORE_WAIT_PROVIDERS[@]}"; do
  for _ in {1..24}; do
    STATE="$(az provider show --namespace "${rp}" --query registrationState -o tsv 2>/dev/null || echo "NotRegistered")"
    if [[ "${STATE}" == "Registered" ]]; then
      break
    fi
    echo "    Waiting for ${rp} registration (${STATE})..."
    sleep 5
  done
done

# 2. Helper: Find a live, non-deprecated OpenAI chat model with >= 8k usable TPM across ctrl + 7 workers
discover_model_with_quota() {
  local region="$1"
  local models_file usage_file existing_file
  models_file="$(mktemp)"
  usage_file="$(mktemp)"
  existing_file="$(mktemp)"

  if ! az cognitiveservices model list --location "${region}" -o json > "${models_file}" 2>/dev/null; then
    rm -f "${models_file}" "${usage_file}" "${existing_file}"
    return 1
  fi
  if ! az cognitiveservices usage list --location "${region}" -o json > "${usage_file}" 2>/dev/null; then
    echo "[]" > "${usage_file}"
  fi

  # Collect existing OpenAI deployments already owned by rg-${PREFIX}-* so re-deployments are 100% idempotent
  echo "[]" > "${existing_file}"
  EXISTING_ACCTS="$(az cognitiveservices account list --query "[?starts_with(resourceGroup, 'rg-${PREFIX}-') && location=='${region}'].[resourceGroup,name]" -o tsv 2>/dev/null || true)"
  if [[ -n "${EXISTING_ACCTS}" ]]; then
    echo "[" > "${existing_file}"
    FIRST_DEP=1
    while IFS=$'\t' read -r erg ename; do
      [[ -z "${erg}" || -z "${ename}" ]] && continue
      DEPS="$(az cognitiveservices account deployment list -g "${erg}" -n "${ename}" -o json 2>/dev/null || echo "[]")"
      if [[ "${DEPS}" != "[]" ]]; then
        [[ ${FIRST_DEP} -eq 0 ]] && echo "," >> "${existing_file}"
        echo "${DEPS}" >> "${existing_file}"
        FIRST_DEP=0
      fi
    done <<< "${EXISTING_ACCTS}"
    echo "]" >> "${existing_file}"
  fi

  python3 - "${models_file}" "${usage_file}" "${existing_file}" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as f:
    models = json.load(f)
with open(sys.argv[2], "r", encoding="utf-8") as f:
    usages = json.load(f)
with open(sys.argv[3], "r", encoding="utf-8") as f:
    existing_nested = json.load(f)

our_existing = {}
preferred_existing_model = None
for dep_list in existing_nested:
    if not isinstance(dep_list, list):
        continue
    for d in dep_list:
        sku_name = (d.get("sku") or {}).get("name") or ""
        cap_val = int((d.get("sku") or {}).get("capacity") or 0)
        m_name = ((d.get("properties") or {}).get("model") or {}).get("name") or ""
        if sku_name and m_name:
            key = f"OpenAI.{sku_name}.{m_name}"
            our_existing[key] = our_existing.get(key, 0) + cap_val
            if not preferred_existing_model:
                preferred_existing_model = m_name

quota_usable = {}
for u in usages:
    name_obj = u.get("name") or {}
    qname = name_obj.get("value") if isinstance(name_obj, dict) else str(name_obj)
    if not qname:
        continue
    limit_val = float(u.get("limit") or 0.0)
    curr_val = float(u.get("currentValue") or 0.0)
    free_val = max(0, int(limit_val - curr_val))
    quota_usable[qname] = free_val + our_existing.get(qname, 0)

blocked_states = {"deprecating", "deprecated", "retired", "legacy"}
preferred_names = [
    "gpt-5.4-mini",
    "gpt-4.1-mini",
    "gpt-5-mini",
    "gpt-4.1-nano",
    "gpt-4o-mini",
    "gpt-4.1",
    "gpt-4o",
    "o4-mini",
]
if preferred_existing_model and preferred_existing_model in preferred_names:
    preferred_names.remove(preferred_existing_model)
    preferred_names.insert(0, preferred_existing_model)

preferred_skus = ["DataZoneStandard", "GlobalStandard", "Standard"]
excluded_substrings = ("embed", "whisper", "dall-e", "tts", "audio", "realtime", "image", "transcribe", "sora")

candidates = []
for entry in models:
    kind = (entry.get("kind") or "OpenAI").strip().lower()
    if kind not in ("openai", ""):
        continue
    m = entry.get("model") or {}
    if (m.get("format") or "").lower() != "openai":
        continue
    lifecycle = (m.get("lifecycleStatus") or "").strip().lower()
    if not lifecycle or lifecycle in blocked_states or "deprecat" in lifecycle:
        continue
    name = m.get("name") or ""
    version = m.get("version") or ""
    if not name or not version:
        continue
    if any(sub in name.lower() for sub in excluded_substrings):
        continue
    caps = m.get("capabilities") or {}
    if str(caps.get("chatCompletion", "true")).lower() != "true":
        continue

    skus = m.get("skus") or []
    for sku_rank, want_sku in enumerate(preferred_skus):
        for s in skus:
            if s.get("name") != want_sku:
                continue
            usage_name = s.get("usageName") or f"OpenAI.{want_sku}.{name}"
            usable = quota_usable.get(usage_name, 0)
            # Need at least 8k TPM total (1k ctrl + 1k * 7 workers)
            if usable < 8:
                continue
            ctrl_cap = min(10, max(1, usable // 8))
            rem = usable - ctrl_cap
            worker_cap = min(20, max(1, rem // 7))
            try:
                model_rank = preferred_names.index(name)
            except ValueError:
                model_rank = 500
            ga_rank = 0 if lifecycle in ("generallyavailable", "stable") else 1
            candidates.append((model_rank, sku_rank, ga_rank, version, name, want_sku, ctrl_cap, worker_cap, usable))

if not candidates:
    sys.exit(1)

candidates.sort(key=lambda x: (x[0], x[1], x[2]))
top = [c for c in candidates if c[:3] == candidates[0][:3]]
top.sort(key=lambda x: x[3], reverse=True)
_, _, _, ver, nm, sku, ctrl_cap, worker_cap, usable = top[0]
print(f"{nm}|{ver}|{sku}|{ctrl_cap}|{worker_cap}|{usable}")
PY
  local rc=$?
  rm -f "${models_file}" "${usage_file}" "${existing_file}"
  return ${rc}
}

# 3. Probe candidate US regions & Function Plan SKUs (FC1 Flex Consumption -> Y1 Classic) via ARM preflight validate
RAW_REGIONS=("${PREFERRED_LOCATION}" "westus2" "centralus" "southcentralus" "northcentralus" "westus3" "eastus")
CANDIDATE_REGIONS=()
for r in "${RAW_REGIONS[@]}"; do
  if [[ " ${CANDIDATE_REGIONS[*]-} " != *" ${r} "* ]]; then
    CANDIDATE_REGIONS+=("${r}")
  fi
done

if [[ -n "${FORCED_PLAN_SKU}" ]]; then
  CANDIDATE_SKUS=("${FORCED_PLAN_SKU}")
else
  CANDIDATE_SKUS=("FC1" "Y1")
fi

CHOSEN_LOCATION=""
CHOSEN_PLAN_SKU=""
CHOSEN_NODE_VER="22"
MODEL_NAME=""
MODEL_VERSION=""
MODEL_SKU=""
CTRL_CAPACITY=10
WORKER_CAPACITY=20

echo "==> Running quota-aware preflight validation across regions & serverless SKUs..."

for region in "${CANDIDATE_REGIONS[@]}"; do
  if [[ -n "${FORCED_MODEL_NAME}" && -n "${FORCED_MODEL_VERSION}" && -n "${FORCED_MODEL_SKU}" ]]; then
    MODEL_NAME="${FORCED_MODEL_NAME}"
    MODEL_VERSION="${FORCED_MODEL_VERSION}"
    MODEL_SKU="${FORCED_MODEL_SKU}"
    CTRL_CAPACITY=10
    WORKER_CAPACITY=20
    MODEL_USABLE="manual"
  else
    if ! MODEL_INFO="$(discover_model_with_quota "${region}")"; then
      echo "    [${region}] Skipped: <8k usable OpenAI chat TPM quota."
      continue
    fi
    IFS='|' read -r MODEL_NAME MODEL_VERSION MODEL_SKU CTRL_CAPACITY WORKER_CAPACITY MODEL_USABLE <<< "${MODEL_INFO}"
  fi

  echo "    [${region}] OpenAI Quota Verified: ${MODEL_NAME} (${MODEL_VERSION}, ${MODEL_SKU}, ctrl=${CTRL_CAPACITY}k + 7x${WORKER_CAPACITY}k / ${MODEL_USABLE}k TPM)"

  for plan_sku in "${CANDIDATE_SKUS[@]}"; do
    for node_ver in "22" "20"; do
      VAL_ERR_FILE="$(mktemp)"
      if az deployment sub validate \
        --name "${PREFIX}-preflight-${region}-${plan_sku}" \
        --location "${region}" \
        --template-file ./infra/main.bicep \
        --parameters \
          prefix="${PREFIX}" \
          location="${region}" \
          computePlanSku="${plan_sku}" \
          nodeRuntimeVersion="${node_ver}" \
          campaignStartDate="${START_DATE}" \
          dailyTargetFloorUsd="${DAILY_FLOOR_USD}" \
          dailySoftLimitUsd="${DAILY_SOFT_USD}" \
          dailyHardLimitUsd="${DAILY_HARD_USD}" \
          globalCampaignCapUsd="${GLOBAL_CAP_USD}" \
          openAiModelName="${MODEL_NAME}" \
          openAiModelVersion="${MODEL_VERSION}" \
          openAiModelSku="${MODEL_SKU}" \
          openAiCapacity="${CTRL_CAPACITY}" \
          workerOpenAiCapacity="${WORKER_CAPACITY}" \
          reportEmailTo="${EMAIL_TO}" \
          reportWebhookUrl="${WEBHOOK_URL}" \
        >/dev/null 2>"${VAL_ERR_FILE}"; then
        rm -f "${VAL_ERR_FILE}"
        CHOSEN_LOCATION="${region}"
        CHOSEN_PLAN_SKU="${plan_sku}"
        CHOSEN_NODE_VER="${node_ver}"
        echo "    [${region}] PASSED ARM Preflight: SKU=${plan_sku}, Node=${node_ver}, Model=${MODEL_NAME}"
        break 3
      else
        SUMMARY_ERR="$(python3 - "${VAL_ERR_FILE}" <<'PY'
import sys
txt = open(sys.argv[1], "r", encoding="utf-8", errors="ignore").read().strip().splitlines()
print(txt[-1][:180] if txt else "Validation rejected")
PY
)"
        rm -f "${VAL_ERR_FILE}"
        if [[ "${SUMMARY_ERR}" == *"SubscriptionIsOverQuotaForSku"* || "${SUMMARY_ERR}" == *"InsufficientQuota"* ]]; then
          echo "    [${region}] ${plan_sku} quota locked on subscription — trying next option..."
          break
        fi
        echo "    [${region}] ${plan_sku} (Node ${node_ver}) rejected: ${SUMMARY_ERR}"
      fi
    done
  done
done

if [[ -z "${CHOSEN_LOCATION}" || -z "${CHOSEN_PLAN_SKU}" ]]; then
  echo "" >&2
  echo "ERROR: Preflight validation did not find sufficient quota across tested US regions." >&2
  exit 1
fi

echo ""
echo "==> Provisioning 8 Isolated Resource Groups + 7 Dedicated Worker AI Foundry Meters + ACS Email:"
echo "    Region       : ${CHOSEN_LOCATION}"
echo "    Compute SKU  : ${CHOSEN_PLAN_SKU} (Node ${CHOSEN_NODE_VER})"
echo "    AI Model     : ${MODEL_NAME} (${MODEL_VERSION}, ${MODEL_SKU}, ctrl=${CTRL_CAPACITY}k + 7x${WORKER_CAPACITY}k TPM)"
echo "    Daily Band   : \$${DAILY_FLOOR_USD} Floor — \$${DAILY_HARD_USD} Cap / workflow (Global 60d Cap: \$${GLOBAL_CAP_USD})"

az deployment sub create \
  --name "${PREFIX}-60d-rollout" \
  --location "${CHOSEN_LOCATION}" \
  --template-file ./infra/main.bicep \
  --parameters \
    prefix="${PREFIX}" \
    location="${CHOSEN_LOCATION}" \
    computePlanSku="${CHOSEN_PLAN_SKU}" \
    nodeRuntimeVersion="${CHOSEN_NODE_VER}" \
    campaignStartDate="${START_DATE}" \
    dailyTargetFloorUsd="${DAILY_FLOOR_USD}" \
    dailySoftLimitUsd="${DAILY_SOFT_USD}" \
    dailyHardLimitUsd="${DAILY_HARD_USD}" \
    globalCampaignCapUsd="${GLOBAL_CAP_USD}" \
    openAiModelName="${MODEL_NAME}" \
    openAiModelVersion="${MODEL_VERSION}" \
    openAiModelSku="${MODEL_SKU}" \
    openAiCapacity="${CTRL_CAPACITY}" \
    workerOpenAiCapacity="${WORKER_CAPACITY}" \
    reportEmailTo="${EMAIL_TO}" \
    reportWebhookUrl="${WEBHOOK_URL}"

BUNDLE_ZIP="azurereupper-${RELEASE_TAG}-functions-bundle.zip"
RELEASE_URL="https://github.com/49Caliber-Labs/AzureReUpper/releases/download/${RELEASE_TAG}/${BUNDLE_ZIP}"

if [[ ! -f "${BUNDLE_ZIP}" ]]; then
  echo "==> Fetching release bundle ${RELEASE_URL} ..."
  if ! curl -fsSL "${RELEASE_URL}" -o "${BUNDLE_ZIP}" 2>/dev/null; then
    echo "==> Building verified Azure Functions bundle locally in Cloud Shell..."
    npm ci
    npm run build
    zip -rq "${BUNDLE_ZIP}" host.json package.json package-lock.json LICENSE README.md dist node_modules
  fi
fi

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
      --src "${BUNDLE_ZIP}"; then
      break
    fi
    if [[ ${attempt} -eq 3 ]]; then
      echo "ERROR: Failed to deploy ${APP} after 3 attempts." >&2
      exit 1
    fi
    echo "    Transient Cloud Shell network blip on ${APP}; retrying in 6s (attempt $((attempt+1))/3)..."
    sleep 6
  done
done

echo ""
echo "==> Launching immediate Day 1 kickstart ticks across all 7 workflows..."
bash ./infra/ops.sh kickstart || true
bash ./infra/ops.sh hud || true

echo ""
echo "============================================================================"
echo "AzureReUpper ${RELEASE_TAG} is LIVE in ${CHOSEN_LOCATION} (${CHOSEN_PLAN_SKU})!"
echo "  Check Status : bash infra/ops.sh status"
echo "  Turn OFF     : bash infra/ops.sh off"
echo "  Turn ON      : bash infra/ops.sh on"
echo "  Send Report  : bash infra/ops.sh report"
echo "============================================================================"
