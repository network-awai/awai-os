#!/bin/bash
set -euo pipefail
source_dir="$(cd "$(dirname "$0")" && pwd -P)"
repo="$(git -C "$source_dir" rev-parse --show-toplevel)"
output="$repo/.agent-output"
mkdir -p "$output/swift-module-cache"
build_dir="$(mktemp -d "$output/awai-vm-build.XXXXXX")"
app="$build_dir/Awai VM.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$source_dir/Info.plist" "$app/Contents/Info.plist"
cp "$source_dir/ui-policy.json" "$app/Contents/Resources/ui-policy.json"
xcrun swiftc -target arm64-apple-macos14.0 -module-cache-path "$output/swift-module-cache" \
    "$source_dir/DriveStorage.swift" "$source_dir/InferenceBridge.swift" "$source_dir/Instance.swift" "$source_dir/ImageDownloader.swift" "$source_dir/UIPolicy.swift" "$source_dir/Forecast.swift" "$source_dir/LauncherView.swift" "$source_dir/App.swift" \
    -o "$app/Contents/MacOS/AwaiVM"
codesign --force --sign - "$app"
codesign --verify --deep --strict "$app"
printf '%s\n' "$app"
