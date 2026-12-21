# Manimani Live Android harness (AWAI-4477)

A small Gradle project that builds the repository sources in place — no copies — and runs them
on an Android VM:

- `app`: harness APK with the itonami `ScreenNavigationService` / `ScreenHierarchyPolicy` and the
  awai-speech `VoiceActivityDetector` / `BargeInMonitor`, plus JVM unit tests for the two pure classes.
- `typecheck`: compiles the edited Tauri plugins (`ScreenToolsPlugin`, `SpeechPlugin`) against small
  stubs of the Tauri and sherpa-onnx APIs. It only type-checks; nothing in it runs.

```
ANDROID_HOME=<sdk> java -cp gradle/wrapper/gradle-wrapper.jar org.gradle.wrapper.GradleWrapperMain \
  :app:testDebugUnitTest :app:assembleDebug :typecheck:compileDebugKotlin
```

On the VM (enable the harness service in accessibility settings first; `am force-stop` disables it):

```
adb shell am start -n network.awai.live4477.harness/network.awai.live4477.HarnessActivity --es cmd hierarchy
adb shell am start -n network.awai.live4477.harness/network.awai.live4477.SecureActivity  --es cmd hierarchy
adb shell am start -n network.awai.live4477.harness/network.awai.live4477.HarnessActivity --es cmd bargein   # or echo
adb shell run-as network.awai.live4477.harness cat files/hierarchy.json   # bargein.json / echo.json
```

A VM run is not a device acceptance. Results: `docs/evidence/awai-4477-manimani-live-android-20261218/`.
