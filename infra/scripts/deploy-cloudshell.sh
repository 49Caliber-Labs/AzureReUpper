#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# AzureReUpper — Zero-Install Azure Cloud Shell Provisioner & Deployer
# Run directly inside https://shell.azure.com (Bash):
#   git clone https://github.com/49Caliber-Labs/AzureReUpper.git && cd AzureReUpper
#   bash ./infra/scripts/deploy-cloudshell.sh --email "jthreet@49caliber.com"
# ============================================================================

PREFIX="azurereupper"
LOCATION="eastus2"
EMAIL_TO=""
WEBHOOK_URL=""
START_DATE="$(date -u +%Y-%m-%d)"
RELEASE_TAG="v1.0.0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix) PREFIX="$2"; shift 2 ;;
    --location) LOCATION="$2"; shift 2 ;;
    --email) EMAIL_TO="$2"; shift 2 ;;
    --webhook) WEBHOOK_URL="$2"; shift 2 ;;
    --start-date) START_DATE="$2"; shift 2 ;;
    --tag) RELEASE_TAG="$2"; shift 2 ;;
    *) echo "Unknown parameter: $1" >&2; exit 1 ;;
  esac
done

SUB_ID="$(az account show --query id -o tsv)"
echo "==> Active Azure Subscription: ${SUB_ID}"
echo "==> Provisioning 8 Isolated Resource Groups (rg-${PREFIX}-ctrl + rg-${PREFIX}-wf01..wf07) in ${LOCATION}..."

az deployment sub create \
  --name "${PREFIX}-60d-rollout" \
  --location "${LOCATION}" \
  --template-file ./infra/main.bicep \
  --parameters \
    prefix="${PREFIX}" \
    location="${LOCATION}" \
    campaignStartDate="${START_DATE}" \
    reportEmailTo="${EMAIL_TO}" \
    reportWebhookUrl="${WEBHOOK_URL}"

BUNDLE_ZIP="azurereupper-${RELEASE_TAG}-functions-bundle.zip"
RELEASE_URL="https://github.com/49Caliber-Labs/AzureReUpper/releases/download/${RELEASE_TAG}/${BUNDLE_ZIP}"

if [[ ! -f "${BUNDLE_ZIP}" ]]; then
  echo "==> Downloading verified release bundle ${RELEASE_URL} ..."
  if ! curl -fsSL "${RELEASE_URL}" -o "${BUNDLE_ZIP}"; then
    echo "==> Release asset download unavailable; building bundle from source..."
    npm ci
    npm run build
    zip -rq "${BUNDLE_ZIP}" host.json package.json package-lock.json dist node_modules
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
