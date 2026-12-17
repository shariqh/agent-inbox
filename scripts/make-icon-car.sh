#!/usr/bin/env bash
# Compiles the macOS 26 layered icon (assets/AppIcon.icon: the envelope on its own layer over the document's
# gradient fill, with dark values) into electron/Assets.car, then pins its hash in assets/icon-manifest.json.
# Run by hand, from anywhere, on a Mac with Xcode 26 or newer, after `npm run generate:icons` changed the .icon
# document or its layers. Nothing in a build or in CI runs it: the packagers copy the committed Assets.car
# (the release jobs run on macos-15, whose @electron/packager cannot compile a .icon itself, and actool's
# bytes are not guaranteed identical between runs, so the compiled file is committed and its hash pinned).
#
#   scripts/make-icon-car.sh
#
# It works in a new temporary folder and copies into electron/ only after every check passed.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
say() { echo "make-icon-car.sh: $*"; }
stop() { echo "make-icon-car.sh: FAILED: $*" >&2; exit 1; }

work="$(mktemp -d "${TMPDIR:-/tmp}/agent-inbox-car.XXXXXX")"

# actool reads Icon Composer documents from Xcode 26 on. When the selected Xcode is older, the newest
# /Applications/Xcode*.app of 26 or newer runs actool, through DEVELOPER_DIR.
selected="$(xcodebuild -version 2>/dev/null | sed -n '1s/^Xcode \([0-9][0-9.]*\).*/\1/p' || true)"
if [ -n "$selected" ] && [ "${selected%%.*}" -ge 26 ]; then
  say "actool from Xcode $selected (the selected Xcode)"
else
  best="$(for xcode in /Applications/Xcode*.app; do
    found="$(plutil -extract CFBundleShortVersionString raw "$xcode/Contents/version.plist" 2>/dev/null)" || continue
    if [ "${found%%.*}" -ge 26 ] 2>/dev/null; then echo "$found $xcode"; fi
  done | sort -t. -k1,1n -k2,2n | tail -n 1)"
  [ -n "$best" ] || stop "no Xcode 26 or newer found (the selected one is ${selected:-none}); actool needs one."
  export DEVELOPER_DIR="${best#* }/Contents/Developer"
  say "actool from Xcode ${best%% *} (${best#* })"
fi

for file in icon.json Assets/envelope-light.png Assets/envelope-dark.png; do
  [ -s "$ROOT/assets/AppIcon.icon/$file" ] || stop "assets/AppIcon.icon/$file is missing; run npm run generate:icons"
done
mkdir -p "$work/out"
cp -R "$ROOT/assets/AppIcon.icon" "$work/AppIcon.icon"
if ! xcrun actool "$work/AppIcon.icon" --compile "$work/out" --platform macosx --minimum-deployment-target 15.0 \
  --app-icon AppIcon --output-partial-info-plist "$work/partial.plist" --target-device mac \
  --errors --warnings --output-format human-readable-text > "$work/actool.txt" 2>&1; then
  cat "$work/actool.txt" >&2
  stop "actool could not compile the icon document (work folder $work)"
fi
# Given a document it cannot find, actool exits 0 and writes nothing.
[ -s "$work/out/Assets.car" ] || stop "actool wrote no Assets.car ($work)"
named="$(plutil -extract CFBundleIconName raw "$work/partial.plist" 2>/dev/null)" || named=""
[ "$named" = AppIcon ] || stop "actool names CFBundleIconName ${named:-nothing}, the packagers write AppIcon ($work)"

cp "$work/out/Assets.car" "$ROOT/electron/Assets.car"
bash "$ROOT/scripts/generate-icons.sh" --pin-car
say "wrote electron/Assets.car and pinned it in assets/icon-manifest.json; work folder $work"
