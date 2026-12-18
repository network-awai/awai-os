#!/usr/bin/env python3
"""Static Android boundary checks for the reviewed owner-internal provider bridge."""

from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[3]
MURAKUMO = ROOT / "apps/murakumo/src-tauri/gen/android/app/src/main/AndroidManifest.xml"
SANKA = ROOT / "android/sanka/AndroidManifest.xml"
BRIDGE = ROOT / "dapps/sanka/host/sanka/bridge.cljs"
PROVIDER = ROOT / "dapps/sanka/host/sanka/provider.cljs"
HOST = ROOT / "android/provider-host/AndroidManifest.xml"


class ProviderBridgeContractTest(unittest.TestCase):
    def test_inference_app_retains_zero_internet(self):
        manifest = MURAKUMO.read_text(encoding="utf-8")
        self.assertNotRegex(manifest, r'android:name="android\.permission\.INTERNET"')
        self.assertIn('android:allowBackup="false"', manifest)
        self.assertIn('android:usesCleartextTraffic="${usesCleartextTraffic}"', manifest)

    def test_sanka_confirmation_app_retains_zero_internet(self):
        manifest = SANKA.read_text(encoding="utf-8")
        self.assertNotRegex(manifest, r'android:name="android\.permission\.INTERNET"')
        self.assertIn('android:allowBackup="false"', manifest)

    def test_bridge_has_no_network_or_logging_implementation(self):
        source = BRIDGE.read_text(encoding="utf-8")
        self.assertNotRegex(source, r'java\.net\.|android\.net\.http|okhttp|HttpURLConnection|Socket\b')
        self.assertNotRegex(source, r'android\.util\.Log|console\.(?:log|error)|System\.(?:out|err)')
        self.assertNotIn("fetch", source)
        self.assertIn("provider/poll-once", source)
        self.assertIn("provider/decode-offer", source)
        self.assertIn("provider/pause", source)
        self.assertIn("provider/withdraw", source)

    def test_bridge_keeps_transport_and_inference_injected_and_allowlisted(self):
        source = BRIDGE.read_text(encoding="utf-8")
        self.assertIn("allowed-origins", source)
        self.assertIn(":post! transport", source)
        self.assertIn(":subscribe! transport", source)
        self.assertIn(":infer inference", source)
        self.assertIn(":signer signer", source)
        self.assertIn(":seal-private boundaries", source)
        self.assertIn("murakumo-inference", PROVIDER.read_text(encoding="utf-8"))

    def test_bridge_does_not_duplicate_adapter_decisions(self):
        source = BRIDGE.read_text(encoding="utf-8")
        self.assertNotRegex(source, r'admit-order|offer-transition|receipt-body|signature-ok\?')
        self.assertNotRegex(source, r'device/|wire/')

    def test_provider_host_is_a_separate_narrow_package(self):
        manifest = HOST.read_text(encoding="utf-8")
        self.assertIn('package="network.awai.providerhost"', manifest)
        self.assertEqual(manifest.count('android.permission.INTERNET'), 1)
        self.assertIn('android:allowBackup="false"', manifest)
        self.assertIn('android:usesCleartextTraffic="false"', manifest)
        self.assertIn('android:foregroundServiceType="dataSync"', manifest)


if __name__ == "__main__":
    unittest.main()
