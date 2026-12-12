#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# AzureReUpper v1.0.2 — Quota-Aware Azure Cloud Shell Provisioner & Deployer
# Short command from ~/AzureReUpper:
#   cd ~/AzureReUpper && git pull && bash infra/deploy.sh jthreet@49caliber.com
# ============================================================================

PREFIX="azurereupper"
PREFERRED_LOCATION="eastus2"
EMAIL_TO=""
WEBHOOK_URL=""
START_DATE="$(date -u +%Y-%m-%d)"
RELEASE_TAG="v1.0.2"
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
if [[ -n "${EMAIL_TO}" ]]; then
  echo "==> Daily Report Recipient   : ${EMAIL_TO}"
fi

# 1. Register required Azure Resource Providers & wait for core compute/storage/AI providers
REQUIRED_PROVIDERS=(
  "Microsoft.CloudShell"
  "Microsoft.Storage"
  "Microsoft.Web"
  "Microsoft.CognitiveServices"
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

CORE_WAIT_PROVIDERS=("Microsoft.Storage" "Microsoft.Web" "Microsoft.CognitiveServices")
for rp in "${CORE_WAIT_PROVIDERS[@]}"; do
  for _ in {1..18}; do
    STATE="$(az provider show --namespace "${rp}" --query registrationState -o tsv 2>/dev/null || echo "NotRegistered")"
    if [[ "${STATE}" == "Registered" ]]; then
      break
    fi
    echo "    Waiting for ${rp} registration (${STATE})..."
    sleep 5
  done
done

# 2. Helper: Find a live, non-deprecated OpenAI chat model with AVAILABLE QUOTA >= 1 in a region
discover_model_with_quota() {
  local region="$1"
  local models_file usage_file
  models_file="$(mktemp)"
  usage_file="$(mktemp)"

  if ! az cognitiveservices model list --location "${region}" -o json > "${models_file}" 2>/dev/null; then
    rm -f "${models_file}" "${usage_file}"
    return 1
  fi
  if ! az cognitiveservices usage list --location "${region}" -o json > "${usage_file}" 2>/dev/null; then
    echo "[]" > "${usage_file}"
  fi

  python3 - "${models_file}" "${usage_file}" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as f:
    models = json.load(f)
with open(sys.argv[2], "r", encoding="utf-8") as f:
    usages = json.load(f)

quota_available = {}
for u in usages:
    name_obj = u.get("name") or {}
    qname = name_obj.get("value") if isinstance(name_obj, dict) else str(name_obj)
    if not qname:
        continue
    limit_val = float(u.get("limit") or 0.0)
    curr_val = float(u.get("currentValue") or 0.0)
    quota_available[qname] = int(limit_val - curr_val)

blocked_states = {"deprecating", "deprecated", "retired", "legacy"}
preferred_names = [
    "gpt-4.1-nano",
    "gpt-4.1-mini",
    "gpt-4o-mini",
    "gpt-4.1",
    "gpt-4o",
    "gpt-5-nano",
    "gpt-5-mini",
    "o4-mini",
]
preferred_skus = ["GlobalStandard", "DataZoneStandard", "Standard"]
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
            avail = quota_available.get(usage_name, 0)
            if avail < 1:
                continue
            cap_info = s.get("capacity") or {}
            step = max(1, int(cap_info.get("step") or 1))
            max_cap = int(cap_info.get("maximum") or avail)
            target_cap = min(avail, max_cap, 10)
            target_cap = max(step, (target_cap // step) * step)
            if target_cap > avail:
                continue
            try:
                model_rank = preferred_names.index(name)
            except ValueError:
                model_rank = 500
            ga_rank = 0 if lifecycle in ("generallyavailable", "stable") else 1
            candidates.append((model_rank, sku_rank, ga_rank, version, name, want_sku, target_cap, avail))

if not candidates:
    sys.exit(1)

candidates.sort(key=lambda x: (x[0], x[1], x[2]))
top = [c for c in candidates if c[:3] == candidates[0][:3]]
top.sort(key=lambda x: x[3], reverse=True)
_, _, _, ver, nm, sku, cap, avail = top[0]
print(f"{nm}|{ver}|{sku}|{cap}|{avail}")
PY
  local rc=$?
  rm -f "${models_file}" "${usage_file}"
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
MODEL_CAPACITY=10

echo "==> Running quota-aware preflight validation across regions & serverless SKUs (FC1 Flex / Y1)..."

for region in "${CANDIDATE_REGIONS[@]}"; do
  if [[ -n "${FORCED_MODEL_NAME}" && -n "${FORCED_MODEL_VERSION}" && -n "${FORCED_MODEL_SKU}" ]]; then
    MODEL_NAME="${FORCED_MODEL_NAME}"
    MODEL_VERSION="${FORCED_MODEL_VERSION}"
    MODEL_SKU="${FORCED_MODEL_SKU}"
    MODEL_CAPACITY=10
    MODEL_AVAIL="manual"
  else
    if ! MODEL_INFO="$(discover_model_with_quota "${region}")"; then
      echo "    [${region}] Skipped: 0 Azure OpenAI chat quota units available."
      continue
    fi
    IFS='|' read -r MODEL_NAME MODEL_VERSION MODEL_SKU MODEL_CAPACITY MODEL_AVAIL <<< "${MODEL_INFO}"
  fi

  echo "    [${region}] OpenAI Quota Verified: ${MODEL_NAME} (${MODEL_VERSION}, ${MODEL_SKU}, capacity=${MODEL_CAPACITY}/${MODEL_AVAIL}k TPM)"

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
          openAiModelName="${MODEL_NAME}" \
          openAiModelVersion="${MODEL_VERSION}" \
          openAiModelSku="${MODEL_SKU}" \
          openAiCapacity="${MODEL_CAPACITY}" \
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
        # Only retry node 20 if the error specifically mentioned runtime/node version; if it's SKU quota, break to next SKU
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
  echo "ERROR: Subscription ${SUB_ID} currently has 0 serverless Function App quota (both FC1 Flex Consumption and Y1) across all tested US regions." >&2
  echo "Either request free App Service quota at https://aka.ms/azure-quota OR let us switch compute to Azure Container Apps (Microsoft.App)." >&2
  exit 1
fi

echo ""
echo "==> Launching Live 60-Day Provisioning:"
echo "    Region       : ${CHOSEN_LOCATION}"
echo "    Compute SKU  : ${CHOSEN_PLAN_SKU} (Node ${CHOSEN_NODE_VER})"
echo "    AI Model     : ${MODEL_NAME} (${MODEL_VERSION}, ${MODEL_SKU}, ${MODEL_CAPACITY}k TPM)"
echo "    Resource Grps: rg-${PREFIX}-ctrl + rg-${PREFIX}-wf01..wf07"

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
    openAiModelName="${MODEL_NAME}" \
    openAiModelVersion="${MODEL_VERSION}" \
    openAiModelSku="${MODEL_SKU}" \
    openAiCapacity="${MODEL_CAPACITY}" \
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
  az functionapp deployment source config-zip \
    --resource-group "${RG}" \
    --name "${APP}" \
    --src "${BUNDLE_ZIP}"
done

echo "==> Deployment complete! Control Plane + 7 Isolated Workflows are live in ${CHOSEN_LOCATION} (${CHOSEN_PLAN_SKU}) for 60 continuous days."
