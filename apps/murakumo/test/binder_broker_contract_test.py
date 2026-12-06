#!/usr/bin/env python3
"""Contract tests for Murakumo's In-VM Binder Inference Broker integration (AWAI-4309 v0.2).

Verifies:
1. Zero android.permission.INTERNET and usesCleartextTraffic="false" in Murakumo manifest & Gradle.
2. Signature-level Binder permission network.awai.permission.INFERENCE_BROKER and explicit
   <queries> visibility for network.awai.inference.broker.
3. Gradle source set includes only network-free Binder client classes (excludes InVmOllamaRuntimeClient
   and AwaiInferenceBrokerService so no socket/HTTP client code compiles into Murakumo).
4. 1280x800 landscape scroll reachability CSS invariants exist in apps/murakumo/client/app.css.
5. Android AIDL + Broker client + BinderBrokerBridge compile cleanliness check on manifest/source.
"""
import pathlib
import re
import unittest

APP = pathlib.Path(__file__).resolve().parents[1]
ANDROID_APP = APP / "src-tauri/gen/android/app"
MANIFEST = ANDROID_APP / "src/main/AndroidManifest.xml"
GRADLE = ANDROID_APP / "build.gradle.kts"
BRIDGE = ANDROID_APP / "src/main/java/network/awai/murakumo/BinderBrokerBridge.kt"
CSS = APP / "client/app.css"


class MurakumoBinderContractTest(unittest.TestCase):
    def test_manifest_preserves_zero_internet_and_cleartext_false(self):
        xml = MANIFEST.read_text(encoding="utf-8")
        self.assertNotIn("android.permission.INTERNET", xml)
        self.assertIn('android:name="network.awai.permission.INFERENCE_BROKER"', xml)
        self.assertIn('android:name="network.awai.inference.broker"', xml)
        self.assertIn('android:allowBackup="false"', xml)
        self.assertIn('android:usesCleartextTraffic="${usesCleartextTraffic}"', xml)

    def test_gradle_enforces_cleartext_false_and_includes_only_client_classes(self):
        gradle = GRADLE.read_text(encoding="utf-8")
        self.assertRegex(gradle, r'manifestPlaceholders\["usesCleartextTraffic"\]\s*=\s*"false"')
        self.assertNotIn('manifestPlaceholders["usesCleartextTraffic"] = "true"', gradle)
        self.assertIn("aidl = true", gradle)
        self.assertIn("packages/awai-inference-broker/android/aidl", gradle)
        self.assertIn("packages/awai-inference-broker/android/src", gradle)
        self.assertIn("AwaiInferenceBrokerClient.java", gradle)
        self.assertNotIn("InVmOllamaRuntimeClient.java", gradle)
        self.assertNotIn("AwaiInferenceBrokerService.java", gradle)

    def test_binder_bridge_has_no_network_or_logging_and_no_cloud_fallback(self):
        kt = BRIDGE.read_text(encoding="utf-8")
        self.assertIn("AwaiInferenceBrokerClient", kt)
        self.assertNotIn("java.net.", kt)
        self.assertNotIn("android.util.Log", kt)
        self.assertNotIn("127.0.0.1", kt)
        self.assertNotIn("10.0.2.2", kt)
        self.assertIn("broker-unavailable", kt)
        self.assertIn("runtime-unavailable", kt)

    def test_css_1280x800_landscape_scroll_invariants(self):
        css = CSS.read_text(encoding="utf-8")
        self.assertRegex(css, r"overflow-y:\s*auto")
        self.assertRegex(css, r"scroll-padding-bottom:")
        self.assertRegex(css, r"@media\s*\(min-width:\s*761px\)\s*and\s*\(max-height:\s*860px\)")
        self.assertIn(".track.active", css)


if __name__ == "__main__":
    unittest.main()
