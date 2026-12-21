#!/usr/bin/env python3
"""Static and host-contract checks for the owner-internal Android provider host."""

from pathlib import Path
import re
import unittest
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parents[3]
HOST = ROOT / "android/provider-host"
MANIFEST = HOST / "AndroidManifest.xml"
ANDROID = "{http://schemas.android.com/apk/res/android}"


class ProviderHostContractTest(unittest.TestCase):
    def test_inference_and_confirmation_apps_retain_zero_internet(self):
        for manifest in (
            ROOT / "apps/murakumo/src-tauri/gen/android/app/src/main/AndroidManifest.xml",
            ROOT / "android/sanka/AndroidManifest.xml",
        ):
            self.assertNotRegex(manifest.read_text(encoding="utf-8"),
                                r'android:name="android\.permission\.INTERNET"')

    def test_provider_host_is_separate_and_narrow(self):
        root = ET.parse(MANIFEST).getroot()
        self.assertEqual(root.attrib["package"], "network.awai.providerhost")
        permissions = [node.attrib[ANDROID + "name"]
                       for node in root.findall("uses-permission")]
        self.assertEqual(permissions, [
            "android.permission.INTERNET",
            "android.permission.FOREGROUND_SERVICE",
            "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
            "network.awai.permission.INFERENCE_BROKER",
        ])
        app = root.find("application")
        self.assertEqual(app.attrib[ANDROID + "allowBackup"], "false")
        self.assertEqual(app.attrib[ANDROID + "usesCleartextTraffic"], "false")
        self.assertEqual(app.attrib[ANDROID + "networkSecurityConfig"],
                         "@xml/network_security_config")
        service = root.find("application/service")
        self.assertEqual(service.attrib[ANDROID + "exported"], "false")
        self.assertEqual(service.attrib[ANDROID + "foregroundServiceType"], "dataSync")
        receiver = root.find("application/receiver")
        self.assertEqual(receiver.attrib[ANDROID + "exported"], "false")

    def test_mailbox_origin_is_fixed_and_https_only(self):
        config = (HOST / "src/network/awai/providerhost/ProviderHostConfig.java").read_text()
        self.assertIn('MAILBOX_ORIGIN = "https://mailbox.awai.network"', config)
        self.assertIn("ALLOWED_MAILBOX_ORIGINS", config)
        self.assertNotIn("http://", config)
        security = (HOST / "res/xml/network_security_config.xml").read_text()
        self.assertIn('cleartextTrafficPermitted="false"', security)
        self.assertIn('<domain includeSubdomains="false">mailbox.awai.network</domain>', security)

    def test_ports_are_injected_and_no_protocol_logic_is_duplicated(self):
        sources = "\n".join(path.read_text() for path in (HOST / "src").rglob("*.java"))
        for token in ("interface MailboxTransport", "interface LocalInference",
                      "interface NonExportableSigner", "interface SealKeyAccess",
                      "interface ForegroundControl", "interface ProviderHostController"):
            self.assertIn(token, sources)
        for forbidden in ("admit-order", "offer-transition", "receipt-body", "signature-ok",
                          "seal-private", "decrypt", "open-canonical", "OkHttp"):
            self.assertNotIn(forbidden, sources)

    def test_consent_requires_native_ticket_and_visible_choice(self):
        activity = (HOST / "src/network/awai/providerhost/ProviderConsentActivity.java").read_text()
        controller = (HOST / "src/network/awai/providerhost/ProviderHostController.java").read_text()
        self.assertIn("offerChosen()", activity)
        self.assertIn("controller.requestOffer(ticket)", activity)
        self.assertIn("requestOffer(String ticket)", controller)
        self.assertIn("setOnClickListener", activity)
        self.assertIn("Pause", activity)
        self.assertIn("Withdraw", activity)
        host = (ROOT / "dapps/sanka/host/sanka/host.cljs").read_text()
        self.assertIn("(:source choice)", host)
        self.assertIn(":native-consent-activity", host)
        self.assertIn(":host/explicit-choice-required", host)
        self.assertIn("(:start! foreground)", host)

    def test_pause_and_withdraw_stop_foreground_polling(self):
        service = (HOST / "src/network/awai/providerhost/ProviderForegroundService.java").read_text()
        host = (ROOT / "dapps/sanka/host/sanka/host.cljs").read_text()
        for action in ("ACTION_PAUSE", "ACTION_WITHDRAW", "ACTION_STOP"):
            self.assertIn(action, service)
        self.assertGreaterEqual(service.count("controller.stopPolling()"), 4)
        self.assertIn("stopForeground(STOP_FOREGROUND_REMOVE)", service)
        self.assertIn("(stop!)", host)
        self.assertIn(":person-chose false", host)

    def test_no_logging_or_persisted_evidence_of_prompt_output_or_keys(self):
        sources = "\n".join(path.read_text() for path in (HOST / "src").rglob("*.java"))
        host = (ROOT / "dapps/sanka/host/sanka/host.cljs").read_text()
        self.assertNotRegex(sources, r'Log\.|println\(|System\.(?:out|err)')
        self.assertNotRegex(host, r'console\.(?:log|error)|FileOutputStream|writeFile|AsyncStorage')
        self.assertNotRegex(host, r'(?:console\.|println|spit|writeFile)[^\n]*(?:prompt|output)')
        self.assertNotRegex(host, r':(?:prompt|output)\s+(?:nil|\")')
        self.assertIn("seal-private (seal-key)", host)
        self.assertIn("NonExportableSigner", sources)

    def test_no_remote_fallback_and_no_production_or_tor_claim(self):
        sources = "\n".join(path.read_text() for path in (HOST / "src").rglob("*.java"))
        host = (ROOT / "dapps/sanka/host/sanka/host.cljs").read_text()
        combined = sources + host
        for forbidden in ("anonymity", "deploy"):
            self.assertNotRegex(combined, re.compile(forbidden, re.I))
        self.assertNotRegex(combined, r'\bTor\b')
        self.assertIn("local inference", host)
        self.assertIn("non-exportable", host)

    def test_adapters_are_wired_to_the_closed_ports_without_remote_fallback(self):
        transport = (HOST / "src/network/awai/providerhost/ProviderMailboxTransport.java").read_text()
        local = (HOST / "src/network/awai/providerhost/MurakumoLocalInference.java").read_text()
        self.assertIn("implements ProviderHostPorts.MailboxTransport", transport)
        self.assertIn("implements ProviderHostPorts.LocalInference", local)
        self.assertIn("Proxy.NO_PROXY", transport)
        self.assertIn("setInstanceFollowRedirects(false)", transport)
        self.assertIn("MAX_BODY_BYTES", transport)
        self.assertIn("MAX_TIMEOUT_MILLIS", transport)
        self.assertNotRegex(transport, r'\bLog\.|println\(|System\.(?:out|err)')
        self.assertNotRegex(local, r'\bLog\.|println\(|System\.(?:out|err)')
        self.assertNotRegex(transport, r'https?://(?!mailbox\.awai\.network)')
        self.assertNotRegex(local, r'https?://|Socket|HttpURLConnection|fetch|proxy|fallback')
        self.assertIn('!ProviderHostConfig.LOCAL_ENGINE.equals(engine)', local)

    def test_providerhost_pin_is_independent_and_fail_closed(self):
        broker = (ROOT / "packages/awai-inference-broker/android/src/network/awai/inference/broker/SignerPinConfig.java").read_text()
        service = (ROOT / "packages/awai-inference-broker/android/src/network/awai/inference/broker/android/AwaiInferenceBrokerService.java").read_text()
        host = (HOST / "src/network/awai/providerhost/MurakumoBrokerBoundary.java").read_text()
        build = (HOST / "build.py").read_text()
        self.assertIn('PROVIDER_HOST_PACKAGE = "network.awai.providerhost"', broker)
        self.assertIn("forProviderHostSpec", broker)
        self.assertIn("providerhost-pin-missing", broker)
        self.assertIn("providerhost-pin-mismatch", broker)
        self.assertIn("forProviderHostSpec", service)
        self.assertIn("isBrokerTrustedAndInstalled", host)
        self.assertIn("AwaiInferenceBrokerClient", (ROOT / "android/provider-host/src/network/awai/providerhost/AndroidBrokerBoundary.java").read_text())
        self.assertIn("broker signer SHA-256 is required", build)
        self.assertNotIn("checkSignatures", host)

    def test_providerhost_has_no_remote_or_murakumo_allowlist_widening(self):
        manifest = (ROOT / "apps/murakumo/src-tauri/gen/android/app/src/main/AndroidManifest.xml").read_text()
        models = (ROOT / "apps/murakumo/src-tauri/gen/android/app/src/main/java/network/awai/murakumo/Models.kt").read_text()
        host = (HOST / "src/network/awai/providerhost/ProviderHostInferenceActivity.java").read_text()
        self.assertNotIn("android.permission.INTERNET", manifest)
        self.assertNotIn('"network.awai.providerhost"', models.split("val allowed=setOf(")[1].split(")")[0])
        # Consent must be broker-owned and launched directly: the broker binds its
        # single-use grant to its OS-attested calling package, so a relay Activity in
        # this package cannot complete the person-tap grant for the generate caller.
        self.assertIn("createVerifiedConsentIntent", host)
        self.assertIn("InferenceOperation.GENERATE.getWireName()", host)
        self.assertFalse((HOST / "src/network/awai/providerhost/ProviderHostBrokerConsentActivity.java").exists())
        self.assertNotIn("ProviderHostBrokerConsentActivity", (HOST / "AndroidManifest.xml").read_text())
        self.assertIn("ProviderHostInferenceActivity", (HOST / "AndroidManifest.xml").read_text())
        self.assertIn('android:name=".ProviderHostInferenceActivity"', (HOST / "AndroidManifest.xml").read_text())
        self.assertIn('android:exported="false"', (HOST / "AndroidManifest.xml").read_text())
        self.assertNotRegex(host, r'Log\.|println\(|System\.(?:out|err)')
        self.assertNotIn("remote", host.lower())


if __name__ == "__main__":
    unittest.main()
