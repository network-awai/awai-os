// Pure-JVM regression tests for AwaiAgentAccess (AWAI-4349 item 1328, AWAI-4477 item 1317, AWAI-4581)
// plus static privapp allowlist and frameworks/base overlay patch safety checks.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PC_AB = path.resolve(HERE, "..");
const AGENT_ACCESS = path.join(PC_AB, "agent-access");
const SRC_PKG = path.join(AGENT_ACCESS, "src/network/awai/agentaccess");

const JAVA_HARNESS = String.raw`
package network.awai.agentaccess;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

public class AgentAccessLogicTest {
    private static void eq(Object actual, Object expected, String msg) {
        if (actual == null ? expected != null : !actual.equals(expected)) {
            throw new AssertionError(msg + ": expected=<" + expected + "> actual=<" + actual + ">");
        }
    }
    private static void ok(boolean cond, String msg) {
        if (!cond) throw new AssertionError(msg);
    }

    public static void main(String[] args) {
        PairingSessionState.Labels en = new PairingSessionState.Labels(
                "Starting pairing…",
                "Pairing address: %1$s",
                "Connect address: %1$s",
                "adb pair %1$s %2$s",
                "adb connect %1$s");
        PairingSessionState.Labels ja = new PairingSessionState.Labels(
                "ペア設定を開始しています…",
                "ペア設定のアドレス: %1$s",
                "接続のアドレス: %1$s",
                "adb pair %1$s %2$s",
                "adb connect %1$s");

        // 1. CODE -> PORT ordering (EN)
        PairingSessionState s1 = new PairingSessionState();
        s1.requestPairing();
        s1.onPairingCode("123456");
        s1.onPairingPort(40123);
        eq(s1.port(), 40123, "CODE->PORT port");
        String out1 = s1.formatPairingLines("192.0.2.10", 39999, false, en);
        ok(out1.contains("Pairing address: 192.0.2.10:40123"), "EN pairing address missing: " + out1);
        ok(out1.contains("adb pair 192.0.2.10:40123 123456"), "EN pair line missing: " + out1);

        // 2. PORT -> CODE ordering (root cause of item:1328 pairEndpointPresent=false)
        PairingSessionState s2 = new PairingSessionState();
        s2.requestPairing();
        s2.onPairingPort(41234);
        s2.onPairingCode("654321");
        eq(s2.port(), 41234, "PORT->CODE must preserve port");
        String out2En = s2.formatPairingLines("192.0.2.20", 38888, false, en);
        String out2Ja = s2.formatPairingLines("192.0.2.20", 38888, false, ja);
        ok(out2En.contains("Pairing address: 192.0.2.20:41234"), "EN PORT->CODE pairing address missing");
        ok(out2Ja.contains("ペア設定のアドレス: 192.0.2.20:41234"), "JA PORT->CODE pairing address missing");
        ok(out2Ja.contains("adb pair 192.0.2.20:41234 654321"), "JA pair line missing");

        // 3. Duplicate CODE broadcast preserves port; invalid port 0/-1 does not clobber
        s2.onPairingCode("654321");
        eq(s2.port(), 41234, "duplicate CODE must preserve port");
        s2.onPairingPort(0);
        s2.onPairingPort(-1);
        s2.onPairingPort(70000);
        eq(s2.port(), 41234, "invalid port must not overwrite valid port");

        // 4. Different CODE resets port cleanly
        s2.onPairingCode("111222");
        eq(s2.port(), 0, "new different CODE must reset stale port");

        // 5. Success / Failed / Disconnected clear state cleanly
        s2.onPairingPort(42222);
        s2.onPairingSuccess();
        eq(s2.code(), null, "success clears code");
        eq(s2.port(), 0, "success clears port");
        eq(s2.note(), PairingSessionState.Note.PAIRED, "success sets note");
        s2.onPairingCode("333444");
        s2.onPairingPort(43333);
        s2.onPairingFailedOrCancelled();
        eq(s2.port(), 0, "fail clears port");
        eq(s2.note(), PairingSessionState.Note.FAILED, "fail sets note");

        // 6. EnrolledControllerPolicy: preserve enrolled on ephemeral revoke, fail closed otherwise
        String shaA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        String shaB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        String fpEnrolled = "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99";
        String fpEphemeral = "11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00";
        long now = 1_700_000_000_000L;
        EnrolledControllerPolicy.ControllerRecord valid = new EnrolledControllerPolicy.ControllerRecord(
                "gad-controller", fpEnrolled, shaA, shaB, now - 1000L, now + 86_400_000L, false);
        ok(valid.isValidRecord(), "valid record");
        ok(EnrolledControllerPolicy.ControllerRecord.deserialize(valid.serialize()) != null, "roundtrip serialize");

        // Reject PEM/op:// in fingerprint
        eq(EnrolledControllerPolicy.normalizeFingerprint("op://vault/key"), "", "op:// rejected");
        eq(EnrolledControllerPolicy.normalizeFingerprint("-----BEGIN " + "PRIVATE KEY-----"), "", "PEM rejected");

        EnrolledControllerPolicy.RevocationPlan keepEnrolled = EnrolledControllerPolicy.planRevocation(
                Arrays.asList(fpEnrolled, fpEphemeral),
                Collections.singletonList(valid),
                now,
                EnrolledControllerPolicy.RevocationMode.EPHEMERAL_LEASE_ONLY);
        eq(keepEnrolled.preservedEnrolledFingerprints.size(), 1, "enrolled preserved");
        eq(keepEnrolled.fingerprintsToUnpair, Collections.singletonList(fpEphemeral), "only ephemeral unpaired");
        eq(keepEnrolled.clearAllDebuggingKeys, false, "must not clearAll when enrolled valid");
        eq(keepEnrolled.preserveWirelessDebugging, true, "must keep wireless debugging when enrolled valid");

        // Fail closed when ZERO enrolled controllers are configured
        EnrolledControllerPolicy.RevocationPlan noneEnrolled = EnrolledControllerPolicy.planRevocation(
                Collections.singletonList(fpEphemeral),
                Collections.<EnrolledControllerPolicy.ControllerRecord>emptyList(),
                now,
                EnrolledControllerPolicy.RevocationMode.EPHEMERAL_LEASE_ONLY);
        eq(noneEnrolled.clearAllDebuggingKeys, true, "fail closed clearAll when none enrolled");
        eq(noneEnrolled.preserveWirelessDebugging, false, "fail closed wifi off when none enrolled");

        // Fail closed when enrolled controller is expired or revoked
        EnrolledControllerPolicy.ControllerRecord expired = new EnrolledControllerPolicy.ControllerRecord(
                "gad-expired", fpEnrolled, shaA, shaB, now - 10_000L, now - 1000L, false);
        EnrolledControllerPolicy.RevocationPlan expPlan = EnrolledControllerPolicy.planRevocation(
                Arrays.asList(fpEnrolled, fpEphemeral),
                Collections.singletonList(expired),
                now,
                EnrolledControllerPolicy.RevocationMode.EPHEMERAL_LEASE_ONLY);
        eq(expPlan.clearAllDebuggingKeys, true, "expired enrolled fails closed");
        eq(expPlan.preserveWirelessDebugging, false, "expired enrolled turns wifi off");

        // Explicit FORGET_SINGLE_CONTROLLER removes enrolled controller and fails closed
        EnrolledControllerPolicy.RevocationPlan forgetOne = EnrolledControllerPolicy.planRevocation(
                Arrays.asList(fpEnrolled, fpEphemeral),
                Collections.singletonList(valid),
                now,
                EnrolledControllerPolicy.RevocationMode.FORGET_SINGLE_CONTROLLER,
                "gad-controller");
        eq(forgetOne.clearAllDebuggingKeys, true, "forget single last enrolled fails closed");
        eq(forgetOne.preserveWirelessDebugging, false, "forget single last enrolled turns wifi off");

        // Explicit FORGET_ALL wipes everything
        EnrolledControllerPolicy.RevocationPlan forgetAll = EnrolledControllerPolicy.planRevocation(
                Arrays.asList(fpEnrolled, fpEphemeral),
                Collections.singletonList(valid),
                now,
                EnrolledControllerPolicy.RevocationMode.FORGET_ALL);
        eq(forgetAll.clearAllDebuggingKeys, true, "forgetAll clears all");
        eq(forgetAll.preserveWirelessDebugging, false, "forgetAll turns wifi off");

        // 7. EscDoubleTapDetector
        EscDoubleTapDetector esc = new EscDoubleTapDetector();
        eq(esc.onKeyEvent(0, 111, 0, 1000L), false, "single Esc must not trigger");
        eq(esc.onKeyEvent(0, 111, 1, 1100L), false, "auto-repeat must not trigger");
        eq(esc.onKeyEvent(0, 111, 0, 1450L), true, "second Esc within 600ms triggers");
        eq(esc.onKeyEvent(0, 111, 0, 1500L), false, "detector resets after trigger");
        eq(esc.onKeyEvent(0, 111, 0, 2300L), false, "slow second Esc > 600ms does not trigger");
        eq(esc.onKeyEvent(0, 4, 0, 2400L), false, "intervening key resets");
        eq(esc.onKeyEvent(0, 111, 0, 2500L), false, "Esc after intervening key waits for pair");

        // 8. LeaseAuditLedger: hash chain, ring cap, and ADR-0093 redaction
        List<LeaseAuditLedger.Entry> ledger = Collections.emptyList();
        ledger = LeaseAuditLedger.append(ledger, 1000L, 100L, "lease-opened", "code 123456 at 192.0.2.10:37000", "ephemeral-lease", "consent-ui", 1, 0);
        String serialized = LeaseAuditLedger.serializeAll(ledger);
        ok(!serialized.contains("123456"), "ledger must redact 6-digit pairing code");
        ok(!serialized.contains("192.0.2.10:37000"), "ledger must redact endpoint");
        ok(LeaseAuditLedger.verifyChain(ledger), "chain verifies after 1 entry");
        ledger = LeaseAuditLedger.append(ledger, 2000L, 200L, "ephemeral-revoked", "op://vault/secret", "ephemeral-lease", "esc-x2", 1, 1);
        ok(!LeaseAuditLedger.serializeAll(ledger).contains("op://"), "ledger must redact op:// URI");
        ok(LeaseAuditLedger.verifyChain(ledger), "chain verifies after 2 entries");
        List<LeaseAuditLedger.Entry> reloaded = LeaseAuditLedger.deserializeAll(LeaseAuditLedger.serializeAll(ledger));
        eq(reloaded.size(), 2, "ledger roundtrip size");
        ok(LeaseAuditLedger.verifyChain(reloaded), "reloaded chain verifies");
        for (int i = 0; i < 80; i++) {
            ledger = LeaseAuditLedger.append(ledger, 3000L + i, 300L + i, "tick", "expired", "ephemeral-lease", "alarm", 0, 1);
        }
        eq(ledger.size(), LeaseAuditLedger.MAX_ENTRIES, "ledger ring buffer bounded");
        ok(LeaseAuditLedger.verifyChain(ledger), "bounded chain still verifies");
        System.out.println("AGENT_ACCESS_LOGIC_OK");
    }
}
`;

test("AwaiAgentAccess pure-Java logic (PairingSessionState, EnrolledControllerPolicy, EscDoubleTapDetector, LeaseAuditLedger)", (t) => {
  if (spawnSync("javac", ["-version"], { stdio: "ignore" }).status !== 0) {
    t.skip("javac unavailable");
    return;
  }
  const dir = mkdtempSync(path.join(tmpdir(), "awai-aa-test-"));
  try {
    const testSrc = path.join(dir, "AgentAccessLogicTest.java");
    writeFileSync(testSrc, JAVA_HARNESS, "utf8");
    const sources = [
      "PairingSessionState.java",
      "EnrolledControllerPolicy.java",
      "EscDoubleTapDetector.java",
      "LeaseAuditLedger.java",
    ].map((f) => path.join(SRC_PKG, f));
    execFileSync("javac", ["--release", "8", "-encoding", "UTF-8", "-d", dir, ...sources, testSrc], { stdio: "pipe" });
    const out = execFileSync("java", ["-cp", dir, "network.awai.agentaccess.AgentAccessLogicTest"], { encoding: "utf8" });
    assert.match(out, /AGENT_ACCESS_LOGIC_OK/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AwaiAgentAccess privapp allowlist stays minimal and overlay patch guards system_ext + MODE_DEFAULT", () => {
  const manifest = readFileSync(path.join(AGENT_ACCESS, "AndroidManifest.xml"), "utf8");
  const privapp = readFileSync(path.join(AGENT_ACCESS, "privapp_allowlist_network.awai.agentaccess.xml"), "utf8");
  const patch = readFileSync(path.join(PC_AB, "patches/frameworks-base-agent-access-overlay.patch"), "utf8");

  assert.match(manifest, /android:versionCode="3"/);
  assert.match(manifest, /android\.permission\.SYSTEM_ALERT_WINDOW/);
  assert.match(manifest, /EscStopReceiver/);
  assert.ok(!manifest.includes("INTERNAL_SYSTEM_WINDOW"));
  assert.ok(!manifest.includes("SYSTEM_APPLICATION_OVERLAY"));

  const allowlisted = [...privapp.matchAll(/<permission name="([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(allowlisted, [
    "android.permission.MANAGE_DEBUGGING",
    "android.permission.WRITE_SECURE_SETTINGS",
  ]);

  assert.match(patch, /MATCH_SYSTEM_ONLY/);
  assert.match(patch, /PRIVATE_FLAG_PRIVILEGED/);
  assert.match(patch, /PRIVATE_FLAG_SYSTEM_EXT/);
  assert.match(patch, /MODE_DEFAULT/);
  assert.match(patch, /OP_SYSTEM_ALERT_WINDOW/);
  assert.match(patch, /Binder\.clearCallingIdentity\(\)/);
  assert.match(patch, /Binder\.restoreCallingIdentity\(token\)/);
  assert.ok(!patch.includes("service.adb.tcp.port"));
});
