#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# AzureReUpper v1.0.1 — Zero-Install Azure Cloud Shell Provisioner & Deployer
# Run directly inside https://shell.azure.com (Bash):
#   git pull && bash ./infra/scripts/deploy-cloudshell.sh --email "jthreet@49caliber.com"
# ============================================================================

PREFIX="azurereupper"
LOCATION="eastus2"
EMAIL_TO=""
WEBHOOK_URL=""
START_DATE="$(date -u +%Y-%m-%d)"
RELEASE_TAG="v1.0.1"
MODEL_NAME=""
MODEL_VERSION=""
MODEL_SKU=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2 ;;
    --location) LOCATION="$2"; shift 2 ;;
    --email) EMAIL_TO="$2"; shift 2 ;;
    --webhook) WEBHOOK_URL="$2"; shift 2 ;;
    --start-date) START_DATE="$2"; shift 2 ;;
    --tag) RELEASE_TAG="$2"; shift 2 ;;
    --model) MODEL_NAME="$2"; shift 2 ;;
    --model-version) MODEL_VERSION="$2"; shift 2 ;;
    --model-sku) MODEL_SKU="$2"; shift 2 ;;
    *) echo "Unknown parameter: $1" >&2; exit 1 ;;
  esac
done

SUB_ID="$(az account show --query id -o tsv)"
echo "==> Active Azure Subscription: ${SUB_ID}"

# 1. Ensure required Azure Resource Providers (including Microsoft.CloudShell) are registered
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

echo "==> Verifying Azure Resource Provider registrations..."
for rp in "${REQUIRED_PROVIDERS[@]}"; do
  STATE="$(az provider show --namespace "${rp}" --query registrationState -o tsv 2>/dev/null || echo "NotRegistered")"
  if [[ "${STATE}" != "Registered" ]]; then
    echo "    Registering ${rp} (current: ${STATE})..."
    az provider register --namespace "${rp}" >/dev/null 2>&1 || true
  fi
done

# 2. Dynamically discover a live, non-deprecated low-cost OpenAI model in the target region
if [[ -z "${MODEL_NAME}" || -z "${MODEL_VERSION}" || -z "${MODEL_SKU}" ]]; then
  echo "==> Querying live non-deprecated Azure OpenAI models in ${LOCATION}..."
  MODEL_JSON_FILE="$(mktemp)"
  az cognitiveservices model list --location "${LOCATION}" -o json > "${MODEL_JSON_FILE}"

  SELECTED_LINE="$(python3 - "${MODEL_JSON_FILE}" <<'PY'
import json
import sys

with open(sys.argv[1], "r", encoding="utf-8") as f:
    items = json.load(f)

blocked_states = {"deprecating", "deprecated", "retired", "legacy"}
preferred_names = [
    "gpt-4.1-nano",
    "gpt-4.1-mini",
    "gpt-4.1",
    "gpt-5-nano",
    "gpt-5-mini",
    "gpt-4o-mini",
    "gpt-4o",
]
preferred_skus = ["GlobalStandard", "DataZoneStandard", "Standard"]

candidates = []
for entry in items:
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
    caps = m.get("capabilities") or {}
    if str(caps.get("chatCompletion", "true")).lower() != "true":
        continue
    skus = m.get("skus") or []
    chosen_sku = None
    chosen_cap = 10
    for want_sku in preferred_skus:
        for s in skus:
            if s.get("name") == want_sku:
                dep_date = (s.get("deprecationDate") or "")
                chosen_sku = want_sku
                cap_info = s.get("capacity") or {}
                default_cap = int(cap_info.get("default") or 10)
                max_cap = int(cap_info.get("maximum") or default_cap)
                chosen_cap = min(max(1, default_cap), max_cap, 10)
                break
        if chosen_sku:
            break
    if not chosen_sku:
        continue
    try:
        rank = preferred_names.index(name)
    except ValueError:
        if "embed" in name.lower() or "whisper" in name.lower() or "dall-e" in name.lower() or "tts" in name.lower() or "audio" in name.lower() or "realtime" in name.lower() or "image" in name.lower():
            continue
        rank = 999
    ga_bonus = 0 if lifecycle in ("generallyavailable", "stable") else 1
    candidates.append((rank, ga_bonus, version, name, chosen_sku, chosen_cap))

if not candidates:
    sys.exit(1)

# Sort by preferred model rank, GA status, then newest version descending
candidates.sort(key=lambda x: (x[0], x[1]))
best_rank, best_ga = candidates[0][0], candidates[0][1]
same_tier = [c for c in candidates if c[0] == best_rank and c[1] == best_ga]
same_tier.sort(key=lambda x: x[2], reverse=True)
_, _, ver, nm, sku, cap = same_tier[0]
print(f"{nm}|{ver}|{sku}|{cap}")
PY
)"
  rm -f "${MODEL_JSON_FILE}"

  if [[ -z "${SELECTED_LINE}" ]]; then
    echo "ERROR: Could not find an active non-deprecated OpenAI chat model in ${LOCATION}." >&2
    exit 1
  fi

  IFS='|' read -r MODEL_NAME MODEL_VERSION MODEL_SKU MODEL_CAPACITY <<< "${SELECTED_LINE}"
else
  MODEL_CAPACITY=10
fi

echo "==> Selected Active Model: ${MODEL_NAME} (version: ${MODEL_VERSION}, sku: ${MODEL_SKU}, capacity: ${MODEL_CAPACITY})"
echo "==> Provisioning 8 Isolated Resource Groups (rg-${PREFIX}-ctrl + rg-${PREFIX}-wf01..wf07) in ${LOCATION}..."

az deployment sub create \
  --name "${PREFIX}-60d-rollout" \
  --location "${LOCATION}" \
  --template-file ./infra/main.bicep \
  --parameters \
    prefix="${PREFIX}" \
    location="${LOCATION}" \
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

echo "==> Deployment complete! Control Plane + 7 Isolated Workflows are live for 60 continuous days."
