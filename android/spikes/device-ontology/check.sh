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
  sdk_source=${2:-.agent-output/sdk/DeviceAppClient.java}
  echo "f245f2435b8de93f9142675245abc0a22b6dd635eedc30e6f110809fedf297ff  $sdk_source" | shasum -a 256 -c
  mkdir -p "$out/android"
  find android/shared/src packages/awai-system-bars/android "$spike/src" -name '*.java' \
    > "$out/android-sources.txt"
  javac --release 17 -cp "$1" -d "$out/android" @"$out/android-sources.txt" "$sdk_source"
  echo "Android adapter and existing HostActivity compiled"
fi
