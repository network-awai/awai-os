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
PLUGIN = ANDROID_APP / "src/main/java/network/awai/murakumo/InferencePlugin.kt"
ERROR_CODES = ANDROID_APP / "src/main/java/network/awai/murakumo/ErrorCodes.kt"
HTML = APP / "client/index.html"
APP_JS = APP / "client/app.js"
CSS = APP / "client/app.css"


class MurakumoBinderContractTest(unittest.TestCase):
    def test_manifest_preserves_zero_internet_and_cleartext_false(self):
        xml = MANIFEST.read_text(encoding="utf-8")
        self.assertNotIn("android.permission.INTERNET", xml)
        self.assertIn('android:name="network.awai.permission.INFERENCE_BROKER"', xml)
        self.assertIn('android:name="network.awai.inference.broker"', xml)
        self.assertIn('android:name="network.awai.inference.broker.ACTION_BIND"', xml)
        self.assertIn('android:name="network.awai.inference.broker.ACTION_REQUEST_CONSENT"', xml)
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
        self.assertIn("SignerPinConfig.java", gradle)
        self.assertIn("SigningCertValidator.java", gradle)
        self.assertIn("BrokerTrustState.java", gradle)
        self.assertIn("AWAI_BROKER_SIGNER_SHA256", gradle)
        self.assertIn("AWAI_RELEASE_SIGNER_SHA256", gradle)
        self.assertIn("verifyReleaseBrokerSignerPin", gradle)
        self.assertNotIn("InVmOllamaRuntimeClient.java", gradle)
        self.assertNotIn("AwaiInferenceBrokerService.java", gradle)
        self.assertNotIn("AwaiInferenceConsentActivity.java", gradle)

    def test_binder_bridge_has_no_network_or_logging_and_no_cloud_fallback(self):
        kt = BRIDGE.read_text(encoding="utf-8")
        self.assertIn("AwaiInferenceBrokerClient", kt)
        self.assertIn("SignerPinConfig.BuildProfile.parseFailClosed", kt)
        self.assertIn("BuildConfig.AWAI_BROKER_SIGNER_SHA256", kt)
        self.assertIn("ACTION_PACKAGE_REPLACED", kt)
        self.assertIn("currentConnectionEpoch", kt)
        self.assertIn("verifyActiveBroker", kt)
        self.assertIn("fun generateViaBroker(", kt)
        self.assertIn("val inferenceExecutor", kt)
        self.assertIn("UUID.randomUUID().toString().lowercase(Locale.ROOT)", kt)
        self.assertNotIn('"murakumo-" + UUID', kt)
        self.assertNotIn("java.net.", kt)
        self.assertNotIn("android.util.Log", kt)
        self.assertNotIn("127.0.0.1", kt)
        self.assertNotIn("10.0.2.2", kt)
        self.assertIn("broker-unavailable", kt)
        self.assertIn("runtime-unavailable", kt)
        self.assertIn("broker-consent-required", kt)
        self.assertIn("broker-session-expired", kt)
        self.assertIn("model-not-allowed", kt)
        self.assertIn("caller-denied", kt)

    def test_plugin_wires_generate_via_broker_with_explicit_consent_and_error_codes(self):
        plugin = PLUGIN.read_text(encoding="utf-8")
        codes = ERROR_CODES.read_text(encoding="utf-8")
        self.assertIn("@Command fun generateViaBroker(", plugin)
        self.assertIn("@ActivityCallback fun brokerConsentResult(", plugin)
        self.assertIn("BinderBrokerBridge.inferenceExecutor.execute", plugin)
        self.assertIn("BinderBrokerBridge.generateViaBroker(", plugin)
        self.assertNotIn("android.util.Log", plugin)
        for code in ("broker-unavailable", "broker-consent-required", "broker-session-expired",
                     "model-not-allowed", "runtime-unavailable", "caller-denied"):
            self.assertIn(f'"{code}"', codes)

    def test_ui_wires_broker_generate_route_and_engine_badge(self):
        html = HTML.read_text(encoding="utf-8")
        js = APP_JS.read_text(encoding="utf-8")
        plugin = PLUGIN.read_text(encoding="utf-8")
        bridge = BRIDGE.read_text(encoding="utf-8")
        client_java = (
            APP.parents[1]
            / "packages/awai-inference-broker/android/src/network/awai/inference/broker/android/AwaiInferenceBrokerClient.java"
        ).read_text(encoding="utf-8")
        self.assertIn('id="result-engine"', html)
        self.assertIn("selectGenerationRoute", js)
        self.assertIn("describeGenerationEngine", js)
        self.assertIn("describeBrokerError", js)
        self.assertIn("describeThisDeviceCard", js)
        self.assertIn("createBrokerStatusController", js)
        self.assertIn("awai-broker-disconnected", js)
        self.assertIn("awai-broker-resume", js)
        self.assertIn("visibilitychange", js)
        self.assertIn("route:'broker'", js)
        self.assertIn("override fun onResume(", plugin)
        self.assertIn("override fun load(", plugin)
        self.assertIn("awai-broker-disconnected", plugin)
        self.assertIn("awai-broker-resume", plugin)
        self.assertIn("setDisconnectListener", bridge)
        self.assertIn("invalidateConnection", bridge)
        client_code = re.sub(r"//.*", "", re.sub(r"/\*[\s\S]*?\*/", "", client_java))
        self.assertIn("onServiceDisconnected", client_code)
        self.assertIn("onBindingDied", client_code)
        self.assertIn("onNullBinding", client_code)
        self.assertIn("setOnDisconnectedListener", client_code)
        self.assertNotIn("checkSignatures", client_code)
        self.assertNotIn("getSigningCertificateHistory", client_code)
        self.assertIn("getApkContentsSigners", client_code)
        self.assertIn("brokerEpoch", plugin)

    def test_css_1280x800_landscape_scroll_invariants(self):
        css = CSS.read_text(encoding="utf-8")
        self.assertRegex(css, r"overflow-y:\s*auto")
        self.assertRegex(css, r"scroll-padding-bottom:")
        self.assertRegex(css, r"@media\s*\(min-width:\s*761px\)\s*and\s*\(max-height:\s*860px\)")
        self.assertIn(".track.active", css)
        self.assertIn(".result-engine", css)

    def test_app_descriptor_exists_offline_and_cross_checks_broker_scopes(self):
        import json
        desc_path = APP / "app-descriptor.json"
        self.assertTrue(desc_path.is_file(), "git-tracked apps/murakumo/app-descriptor.json is required")
        desc = json.loads(desc_path.read_text(encoding="utf-8"))
        self.assertEqual(desc.get("schema"), "kotoba.app.client-runtime.v1")
        self.assertEqual(desc.get("operations"), [])
        self.assertEqual(desc.get("workers"), [])
        self.assertEqual(
            set(desc.keys()),
            {"schema", "target", "profile", "entry", "local-state", "workers", "operations"},
        )
        build_js = (APP / "scripts/build.mjs").read_text(encoding="utf-8")
        self.assertIn("assertMurakumoDescriptor", build_js)
        self.assertIn("app-descriptor.json", build_js)


if __name__ == "__main__":
    unittest.main()
