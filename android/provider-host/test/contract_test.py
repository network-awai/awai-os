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
            "network.awai.permission.LOCAL_INFERENCE",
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
                          "seal-private", "decrypt", "open-canonical", "HttpURLConnection",
                          "OkHttp", "Socket"):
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
        self.assertNotIn(":prompt", host)
        self.assertNotIn(":output", host)
        self.assertIn("seal-private (seal-key)", host)
        self.assertIn("NonExportableSigner", sources)

    def test_no_remote_fallback_and_no_production_or_tor_claim(self):
        sources = "\n".join(path.read_text() for path in (HOST / "src").rglob("*.java"))
        host = (ROOT / "dapps/sanka/host/sanka/host.cljs").read_text()
        combined = sources + host
        for forbidden in ("fallback", "anonymity", "production", "deploy"):
            self.assertNotRegex(combined, re.compile(forbidden, re.I))
        self.assertNotRegex(combined, r'\bTor\b')
        self.assertIn("local inference", host)
        self.assertIn("non-exportable", host)


if __name__ == "__main__":
    unittest.main()
