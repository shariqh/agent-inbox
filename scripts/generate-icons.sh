#!/usr/bin/env bash
# Deterministically derive every icon asset from the numbers in scripts/draw-icon.mjs: the SVG sources
# (assets/icon.svg, icon-dark.svg, icon-mark.svg, icon-platform.svg), the Icon Composer document and its two
# layers (assets/AppIcon.icon), the favicons, the .icns, the .ico and the 1024 px Linux PNG. Assets.car is
# the one output this script does not make: it needs Xcode 26 or newer, so scripts/make-icon-car.sh compiles it
# by hand and pins it here with --pin-car.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CHECK=false
PIN_CAR=false
if [[ "${1:-}" == "--check" ]]; then
  CHECK=true
elif [[ "${1:-}" == "--pin-car" ]]; then
  PIN_CAR=true
elif [[ $# -gt 0 ]]; then
  echo "usage: npm run generate:icons [-- --check]" >&2
  exit 2
fi

for tool in iconutil shasum sips cmp node; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "generate-icons: required tool '$tool' is unavailable" >&2
    exit 1
  fi
done
if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "generate-icons: iconutil requires macOS" >&2
  exit 1
fi

TMP="$(mktemp -d "${TMPDIR:-/tmp}/agent-inbox-icons.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
ICONSET="$TMP/AgentInbox.iconset"
mkdir -p "$ICONSET" "$TMP/public" "$TMP/assets/AppIcon.icon/Assets" "$TMP/electron" "$TMP/draw"
MANIFEST="$ROOT/assets/icon-manifest.json"
ICON_DOC="assets/AppIcon.icon/icon.json"
LAYER_LIGHT="assets/AppIcon.icon/Assets/envelope-light.png"
LAYER_DARK="assets/AppIcon.icon/Assets/envelope-dark.png"
CAR="electron/Assets.car"

sha256() {
  shasum -a 256 "$1" | awk '{print $1}'
}

# The manifest's pins as "key<TAB>hash" lines, read once: every lookup below is a grep, not a node start.
MANIFEST_FLAT=""
if [[ -f "$MANIFEST" ]]; then
  MANIFEST_FLAT="$(node -e '
    const manifest = require(process.argv[1])
    for (const group of ["sources", "outputs"]) {
      for (const [key, value] of Object.entries(manifest[group] ?? {})) {
        if (typeof value === "string") console.log(`${group}.${key}\t${value}`)
      }
    }
  ' "$MANIFEST")"
fi
manifest_hash() {
  printf '%s\n' "$MANIFEST_FLAT" | awk -F'\t' -v key="$1" '$1 == key { printf "%s", $2; found = 1 } END { exit !found }'
}

# What Assets.car was compiled from: the Icon Composer document and its two layers. A changed layer or
# document leaves a stale Assets.car until scripts/make-icon-car.sh compiles it again.
car_inputs_hash() {
  printf '%s\n%s\n%s\n' "$(sha256 "$1/$ICON_DOC")" "$(sha256 "$1/$LAYER_LIGHT")" "$(sha256 "$1/$LAYER_DARK")" |
    shasum -a 256 | awk '{print $1}'
}

if $PIN_CAR; then
  [[ -s "$ROOT/$CAR" ]] || { echo "generate-icons: missing $CAR" >&2; exit 1; }
  node -e '
    const fs = require("node:fs")
    const [manifestPath, car, from] = process.argv.slice(1)
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"))
    manifest.outputs.assetsCar = car
    manifest.outputs.assetsCarFrom = from
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n")
  ' "$MANIFEST" "$(sha256 "$ROOT/$CAR")" "$(car_inputs_hash "$ROOT")"
  exit 0
fi

if $CHECK; then
  [[ -f "$MANIFEST" ]] || {
    echo "generate-icons: missing assets/icon-manifest.json" >&2
    exit 1
  }
  check_hash() {
    local key="$1" file="$2"
    [[ -f "$file" ]] && [[ "$(sha256 "$file")" == "$(manifest_hash "$key")" ]] || {
      echo "generate-icons: stale or missing ${file#"$ROOT/"}" >&2
      return 1
    }
  }
  stale=false
  check_hash "sources.icon" "$ROOT/assets/icon.svg" || stale=true
  check_hash "sources.iconDark" "$ROOT/assets/icon-dark.svg" || stale=true
  check_hash "sources.mark" "$ROOT/assets/icon-mark.svg" || stale=true
  check_hash "sources.platform" "$ROOT/assets/icon-platform.svg" || stale=true
  check_hash "sources.drawScript" "$ROOT/scripts/draw-icon.mjs" || stale=true
  check_hash "sources.iconDocument" "$ROOT/$ICON_DOC" || stale=true
  check_hash "outputs.icon1024" "$ROOT/assets/icon-1024.png" || stale=true
  check_hash "outputs.faviconSvg" "$ROOT/public/favicon.svg" || stale=true
  check_hash "outputs.favicon16" "$ROOT/public/favicon-16.png" || stale=true
  check_hash "outputs.favicon32" "$ROOT/public/favicon-32.png" || stale=true
  check_hash "outputs.markSvg" "$ROOT/public/icon-mark.svg" || stale=true
  check_hash "outputs.icns" "$ROOT/electron/icon.icns" || stale=true
  check_hash "outputs.ico" "$ROOT/electron/icon.ico" || stale=true
  check_hash "outputs.layerLight" "$ROOT/$LAYER_LIGHT" || stale=true
  check_hash "outputs.layerDark" "$ROOT/$LAYER_DARK" || stale=true
  check_hash "outputs.assetsCar" "$ROOT/$CAR" || stale=true
  [[ "$(car_inputs_hash "$ROOT")" == "$(manifest_hash outputs.assetsCarFrom)" ]] || {
    echo "generate-icons: electron/Assets.car was compiled from other layers; run scripts/make-icon-car.sh" >&2
    stale=true
  }
  # The committed pictures must be what the drawing script draws now.
  node "$ROOT/scripts/draw-icon.mjs" "$TMP/draw"
  for pair in icon.svg:assets/icon.svg icon-dark.svg:assets/icon-dark.svg icon-mark.svg:assets/icon-mark.svg \
    icon-platform.svg:assets/icon-platform.svg "AppIcon.icon/icon.json:$ICON_DOC"; do
    cmp -s "$TMP/draw/${pair%%:*}" "$ROOT/${pair#*:}" || {
      echo "generate-icons: ${pair#*:} is not what scripts/draw-icon.mjs draws" >&2
      stale=true
    }
  done
  cmp -s "$ROOT/assets/icon.svg" "$ROOT/public/favicon.svg" || {
    echo "generate-icons: public/favicon.svg does not match assets/icon.svg" >&2
    stale=true
  }
  cmp -s "$ROOT/assets/icon-mark.svg" "$ROOT/public/icon-mark.svg" || {
    echo "generate-icons: public/icon-mark.svg does not match assets/icon-mark.svg" >&2
    stale=true
  }
  dimensions() {
    sips -g pixelWidth -g pixelHeight "$1" 2>/dev/null |
      awk '/pixelWidth/{w=$2}/pixelHeight/{h=$2}END{print w "x" h}'
  }
  [[ "$(dimensions "$ROOT/assets/icon-1024.png")" == "1024x1024" ]] || stale=true
  [[ "$(dimensions "$ROOT/public/favicon-16.png")" == "16x16" ]] || stale=true
  [[ "$(dimensions "$ROOT/public/favicon-32.png")" == "32x32" ]] || stale=true
  [[ "$(dimensions "$ROOT/$LAYER_LIGHT")" == "1024x1024" ]] || stale=true
  [[ "$(dimensions "$ROOT/$LAYER_DARK")" == "1024x1024" ]] || stale=true
  iconutil --convert iconset --output "$ICONSET" "$ROOT/electron/icon.icns"
  for rep in \
    icon_16x16.png icon_16x16@2x.png \
    icon_32x32.png icon_32x32@2x.png \
    icon_128x128.png icon_128x128@2x.png \
    icon_256x256.png icon_256x256@2x.png \
    icon_512x512.png icon_512x512@2x.png; do
    [[ -f "$ICONSET/$rep" ]] || stale=true
  done
  $stale && exit 1
  exit 0
fi

command -v rsvg-convert >/dev/null 2>&1 || {
  echo "generate-icons: required tool 'rsvg-convert' is unavailable" >&2
  exit 1
}

render() {
  local source="$1" size="$2" output="$3"
  rsvg-convert --width "$size" --height "$size" --keep-aspect-ratio \
    --output "$output" "$source"
}

DRAW="$TMP/draw"
node "$ROOT/scripts/draw-icon.mjs" "$DRAW"
cp "$DRAW/icon.svg" "$TMP/assets/icon.svg"
cp "$DRAW/icon-dark.svg" "$TMP/assets/icon-dark.svg"
cp "$DRAW/icon-mark.svg" "$TMP/assets/icon-mark.svg"
cp "$DRAW/icon-platform.svg" "$TMP/assets/icon-platform.svg"
cp "$DRAW/AppIcon.icon/icon.json" "$TMP/$ICON_DOC"
render "$DRAW/layer-light.svg" 1024 "$TMP/$LAYER_LIGHT"
render "$DRAW/layer-dark.svg" 1024 "$TMP/$LAYER_DARK"

# The Linux PNG, the .icns and the .ico carry the macOS grid shape (Windows and Linux apply none of their own);
# the favicons and the in-product mark use the web tile (rounded square, 22.5% corners). At 16 and 32 px the
# strokes are 9% (the -small drawings).
render "$DRAW/icon-platform.svg" 1024 "$TMP/assets/icon-1024.png"
cp "$DRAW/icon.svg" "$TMP/public/favicon.svg"
cp "$DRAW/icon-mark.svg" "$TMP/public/icon-mark.svg"
render "$DRAW/web-small.svg" 16 "$TMP/public/favicon-16.png"
render "$DRAW/web-small.svg" 32 "$TMP/public/favicon-32.png"
render "$DRAW/icon-platform.svg" 256 "$TMP/electron/icon-256.png"

render "$DRAW/platform-small.svg" 16 "$ICONSET/icon_16x16.png"
render "$DRAW/platform-small.svg" 32 "$ICONSET/icon_16x16@2x.png"
render "$DRAW/platform-small.svg" 32 "$ICONSET/icon_32x32.png"
render "$DRAW/icon-platform.svg" 64 "$ICONSET/icon_32x32@2x.png"
render "$DRAW/icon-platform.svg" 128 "$ICONSET/icon_128x128.png"
render "$DRAW/icon-platform.svg" 256 "$ICONSET/icon_128x128@2x.png"
render "$DRAW/icon-platform.svg" 256 "$ICONSET/icon_256x256.png"
render "$DRAW/icon-platform.svg" 512 "$ICONSET/icon_256x256@2x.png"
render "$DRAW/icon-platform.svg" 512 "$ICONSET/icon_512x512.png"
render "$DRAW/icon-platform.svg" 1024 "$ICONSET/icon_512x512@2x.png"
iconutil --convert icns --output "$TMP/electron/icon.icns" "$ICONSET"
render "$DRAW/platform-small.svg" 16 "$TMP/electron/icon-16.png"
render "$DRAW/platform-small.svg" 32 "$TMP/electron/icon-32.png"
node "$ROOT/scripts/build-windows-ico.mjs" "$TMP/electron/icon.ico" \
  "$TMP/electron/icon-16.png" "$TMP/electron/icon-32.png" "$TMP/electron/icon-256.png"
rm "$TMP/electron/icon-256.png" "$TMP/electron/icon-16.png" "$TMP/electron/icon-32.png"

# Assets.car is compiled by hand (scripts/make-icon-car.sh), so its pin is kept from the last run.
CAR_HASH="$(manifest_hash outputs.assetsCar 2>/dev/null || true)"
CAR_FROM="$(manifest_hash outputs.assetsCarFrom 2>/dev/null || true)"

cat > "$TMP/assets/icon-manifest.json" <<EOF
{
  "schema": 2,
  "sources": {
    "icon": "$(sha256 "$TMP/assets/icon.svg")",
    "iconDark": "$(sha256 "$TMP/assets/icon-dark.svg")",
    "mark": "$(sha256 "$TMP/assets/icon-mark.svg")",
    "platform": "$(sha256 "$TMP/assets/icon-platform.svg")",
    "drawScript": "$(sha256 "$ROOT/scripts/draw-icon.mjs")",
    "iconDocument": "$(sha256 "$TMP/$ICON_DOC")"
  },
  "outputs": {
    "icon1024": "$(sha256 "$TMP/assets/icon-1024.png")",
    "faviconSvg": "$(sha256 "$TMP/public/favicon.svg")",
    "favicon16": "$(sha256 "$TMP/public/favicon-16.png")",
    "favicon32": "$(sha256 "$TMP/public/favicon-32.png")",
    "markSvg": "$(sha256 "$TMP/public/icon-mark.svg")",
    "icns": "$(sha256 "$TMP/electron/icon.icns")",
    "ico": "$(sha256 "$TMP/electron/icon.ico")",
    "layerLight": "$(sha256 "$TMP/$LAYER_LIGHT")",
    "layerDark": "$(sha256 "$TMP/$LAYER_DARK")",
    "assetsCar": "$CAR_HASH",
    "assetsCarFrom": "$CAR_FROM"
  }
}
EOF

outputs=(
  "assets/icon-1024.png"
  "assets/icon-manifest.json"
  "assets/icon.svg"
  "assets/icon-dark.svg"
  "assets/icon-mark.svg"
  "assets/icon-platform.svg"
  "$ICON_DOC"
  "$LAYER_LIGHT"
  "$LAYER_DARK"
  "public/favicon.svg"
  "public/favicon-16.png"
  "public/favicon-32.png"
  "public/icon-mark.svg"
  "electron/icon.icns"
  "electron/icon.ico"
)

for output in "${outputs[@]}"; do
  mkdir -p "$(dirname "$ROOT/$output")"
  mv "$TMP/$output" "$ROOT/$output"
done
