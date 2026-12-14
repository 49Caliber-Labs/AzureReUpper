#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# AzureReUpper — Native macOS Application Bundle Builder (dist/macos/AzureReUpper.app)
# Builds a zero-dependency double-clickable macOS .app bundle for /Applications
# ============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
APP_DIR="${REPO_ROOT}/dist/macos/AzureReUpper.app"
CONTENTS_DIR="${APP_DIR}/Contents"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"

if [[ ! -f "${REPO_ROOT}/dist/client/index.html" ]]; then
  echo "==> Building standalone client bundle..."
  (cd "${REPO_ROOT}" && npm run build)
fi

rm -rf "${APP_DIR}"
mkdir -p "${MACOS_DIR}" "${RESOURCES_DIR}/client"

cp -R "${REPO_ROOT}/dist/client/"* "${RESOURCES_DIR}/client/"

# Generate native macOS .icns on macOS if iconutil is present
if command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
  ICONSET_DIR="$(mktemp -d)/AppIcon.iconset"
  mkdir -p "${ICONSET_DIR}"
  SRC_PNG="${REPO_ROOT}/dist/client/icon-1024.png"
  for sz in 16 32 128 256 512; do
    sips -z "${sz}" "${sz}" "${SRC_PNG}" --out "${ICONSET_DIR}/icon_${sz}x${sz}.png" >/dev/null 2>&1
    dbl=$((sz * 2))
    sips -z "${dbl}" "${dbl}" "${SRC_PNG}" --out "${ICONSET_DIR}/icon_${sz}x${sz}@2x.png" >/dev/null 2>&1
  done
  iconutil -c icns "${ICONSET_DIR}" -o "${RESOURCES_DIR}/AppIcon.icns" || true
  rm -rf "$(dirname "${ICONSET_DIR}")"
fi

cat > "${CONTENTS_DIR}/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key>
  <string>AzureReUpper</string>
  <key>CFBundleExecutable</key>
  <string>AzureReUpper</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.caliber49.azurereupper.macos</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>AzureReUpper</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.3.0</string>
  <key>CFBundleVersion</key>
  <string>1.3.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST

cat > "${MACOS_DIR}/AzureReUpper" <<'LAUNCHER'
#!/usr/bin/env bash
set -euo pipefail

BUNDLE_RES="$(cd "$(dirname "$0")/../Resources" && pwd)"
CONFIG_DIR="${HOME}/Library/Application Support/AzureReUpper"
CONFIG_FILE="${CONFIG_DIR}/connection.json"
mkdir -p "${CONFIG_DIR}"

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
  SAVED_URL="file://${BUNDLE_RES}/client/index.html"
fi

EDGE_APP="/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
CHROME_APP="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
BRAVE_APP="/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"

if [[ -x "${EDGE_APP}" ]]; then
  exec "${EDGE_APP}" --app="${SAVED_URL}" --window-size=1340,900
elif [[ -x "${CHROME_APP}" ]]; then
  exec "${CHROME_APP}" --app="${SAVED_URL}" --window-size=1340,900
elif [[ -x "${BRAVE_APP}" ]]; then
  exec "${BRAVE_APP}" --app="${SAVED_URL}" --window-size=1340,900
else
  open "${SAVED_URL}"
fi
LAUNCHER

chmod +x "${MACOS_DIR}/AzureReUpper"
echo "==> Built macOS Application Bundle: ${APP_DIR}"
echo "    Drag '${APP_DIR}' to /Applications or run: open '${APP_DIR}'"
