#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# AzureReUpper — macOS Finder Double-Click Launcher (.command)
# Double-click in Finder or run: ./Launch-AzureReUpper-HUD.command [--compact|--reset]
# ============================================================================

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_FILE="${REPO_DIR}/.hud-connection.json"
COMPACT=0

for arg in "$@"; do
  case "${arg}" in
    --compact) COMPACT=1 ;;
    --reset) rm -f "${CONFIG_FILE}" ;;
  esac
done

SAVED_URL=""
if [[ -f "${CONFIG_FILE}" ]] && command -v python3 >/dev/null 2>&1; then
  SAVED_URL="$(python3 - "${CONFIG_FILE}" <<'PY'
import json, sys
try:
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        print((json.load(f).get("hudUrl") or "").strip())
except Exception:
    print("")
PY
)"
fi

if [[ -z "${SAVED_URL}" ]]; then
  if command -v osascript >/dev/null 2>&1; then
    SAVED_URL="$(osascript <<'APPLESCRIPT' 2>/dev/null || true
set dlgResult to display dialog "Paste your AzureReUpper Live HUD URL (printed by 'bash infra/ops.sh hud' in Azure Cloud Shell), or click OK for local http://127.0.0.1:4960:" default answer "" with title "AzureReUpper — Connect Control Deck (macOS)" buttons {"Cancel", "Connect"} default button "Connect"
return text returned of dlgResult
APPLESCRIPT
)"
  fi

  if [[ -n "${SAVED_URL}" ]]; then
    python3 - "${CONFIG_FILE}" "${SAVED_URL}" <<'PY'
import json, sys
with open(sys.argv[1], "w", encoding="utf-8") as f:
    json.dump({"hudUrl": sys.argv[2].strip()}, f, indent=2)
PY
  elif [[ -f "${REPO_DIR}/dist/client/index.html" ]]; then
    SAVED_URL="file://${REPO_DIR}/dist/client/index.html"
  else
    SAVED_URL="http://127.0.0.1:4960"
  fi
fi

WIN_SIZE="1340,900"
if [[ "${COMPACT}" -eq 1 ]]; then
  WIN_SIZE="470,680"
fi

CHROME_APP="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
EDGE_APP="/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
BRAVE_APP="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"

if [[ -x "${EDGE_APP}" ]]; then
  nohup "${EDGE_APP}" --app="${SAVED_URL}" --window-size="${WIN_SIZE}" >/dev/null 2>&1 &
elif [[ -x "${CHROME_APP}" ]]; then
  nohup "${CHROME_APP}" --app="${SAVED_URL}" --window-size="${WIN_SIZE}" >/dev/null 2>&1 &
elif [[ -x "${BRAVE_APP}" ]]; then
  nohup "${BRAVE_APP}" --app="${SAVED_URL}" --window-size="${WIN_SIZE}" >/dev/null 2>&1 &
else
  open "${SAVED_URL}"
fi
