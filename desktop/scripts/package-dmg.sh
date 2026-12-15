#!/bin/bash
set -euo pipefail

# Package the exact app already signed and checked by verify-bundle.mjs.
image=${1:?Pass an output DMG path}
app="desktop/src-tauri/target/release/bundle/macos/Agent Control.app"
[[ "$(lipo -archs "$app/Contents/MacOS/agent-control-desktop")" == arm64 ]]
work=$(mktemp -d "${TMPDIR:-/tmp}/agent-control-dmg.XXXXXXXX")
cleanup() {
  if [[ -d "$work/mount/Agent Control.app" ]]; then
    # WebKit and the child service may still be releasing the volume.
    for delay in 1 2 3 5; do
      hdiutil detach "$work/mount" && break
      sleep "$delay"
    done
  fi
  if [[ -d "$work/mount/Agent Control.app" ]]; then
    hdiutil detach "$work/mount" || return 1
  fi
  rm -r "$work"
}
trap cleanup EXIT
mkdir "$work/volume" "$work/mount"
ditto "$app" "$work/volume/Agent Control.app"
ln -s /Applications "$work/volume/Applications"
hdiutil create -volname "Agent Control" -srcfolder "$work/volume" -format UDZO "$image"
# DiskImages may briefly keep a new image locked after create returns.
verify_image() {
  for delay in 1 2 3 5; do
    hdiutil verify "$image" && return 0
    sleep "$delay"
  done
  hdiutil verify "$image"
}
verify_image
hdiutil attach -nobrowse -readonly -mountpoint "$work/mount" "$image"
codesign --verify --deep --strict "$work/mount/Agent Control.app"
node desktop/scripts/check-app.mjs "$work/mount/Agent Control.app"
