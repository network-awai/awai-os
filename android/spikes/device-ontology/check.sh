#!/usr/bin/env bash
set -eu

cd "$(dirname "$0")/../../.."
spike=android/spikes/device-ontology
out=.agent-output/device-ontology
mkdir -p "$out/jvm"

javac --release 8 -Xlint:-options -d "$out/jvm" \
  "$spike/src/network/awai/platform/InstalledAppRead.java" \
  "$spike/test/network/awai/platform/InstalledAppReadCheck.java"
java -cp "$out/jvm" network.awai.platform.InstalledAppReadCheck

if [ "$#" -gt 0 ]; then
  mkdir -p "$out/android"
  find android/shared/src packages/awai-system-bars/android "$spike/src" -name '*.java' \
    > "$out/android-sources.txt"
  javac --release 8 -Xlint:-options -cp "$1" -d "$out/android" @"$out/android-sources.txt"
  echo "Android adapter and existing HostActivity compiled"
fi
