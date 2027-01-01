// Pure-JVM regression tests for AwaiAgentAccess (AWAI-4349 item 1328, AWAI-4477 item 1317, AWAI-4581)
// plus static privapp allowlist and frameworks/base overlay patch safety checks.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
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

        // The bar and the notification speak of Esc only while a service hears it in every window (AWAI-5170)
        String itonami = "network.itonami.app/.ScreenNavigationService", reader = "com.android.talkback/.TalkBackService";
        eq(EscStopPolicy.leaseLine("ends in 9 min", "Esc x2 to stop", Arrays.asList(reader, itonami)), "ends in 9 min \u00b7 Esc x2 to stop", "service running");
        eq(EscStopPolicy.leaseLine("ends in 9 min", "Esc x2 to stop", Arrays.asList(reader)), "ends in 9 min", "no such service");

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

        // 9. EscStopPolicy end-to-end: 4 required scenarios + sender auth
        List<LeaseAuditLedger.Entry> baseLedger = LeaseAuditLedger.append(
                Collections.<LeaseAuditLedger.Entry>emptyList(),
                now, 1_000L, "lease-opened", "consent-turn-on", "ephemeral-lease", "consent-ui", 1, 0);
        EscDoubleTapDetector policyDet = new EscDoubleTapDetector();

        // Scenario A: single Esc while lease active -> no revoke, no receipt; ACTION_UP preserves pending tap
        EscStopPolicy.Outcome sA1 = EscStopPolicy.handleKeyEventAndRevoke(
                policyDet, true, 0, 111, 0, 1000L, now,
                Arrays.asList(fpEnrolled, fpEphemeral), Collections.singletonList(valid),
                baseLedger, EscStopPolicy.TRIGGER_ACTIVITY);
        eq(sA1.revoked, false, "single Esc must not revoke");
        eq(sA1.receipt, null, "single Esc must not emit receipt");
        eq(sA1.ledger.size(), 1, "single Esc must not append audit entry");
        EscStopPolicy.Outcome sAUp = EscStopPolicy.handleKeyEventAndRevoke(
                policyDet, true, 1, 111, 0, 1050L, now + 50L,
                Arrays.asList(fpEnrolled, fpEphemeral), Collections.singletonList(valid),
                sA1.ledger, EscStopPolicy.TRIGGER_ACTIVITY);
        eq(sAUp.revoked, false, "ACTION_UP must not revoke");
        EscStopPolicy.Outcome sARepeat = EscStopPolicy.handleKeyEventAndRevoke(
                policyDet, true, 0, 111, 1, 1100L, now + 100L,
                Arrays.asList(fpEnrolled, fpEphemeral), Collections.singletonList(valid),
                sAUp.ledger, EscStopPolicy.TRIGGER_ACTIVITY);
        eq(sARepeat.revoked, false, "auto-repeat Esc must not revoke");

        // Scenario B1: double Esc at exact 600ms boundary while active (1 enrolled preserved)
        EscStopPolicy.Outcome sB1 = EscStopPolicy.handleKeyEventAndRevoke(
                policyDet, true, 0, 111, 0, 1600L, now + 600L,
                Arrays.asList(fpEnrolled, fpEphemeral), Collections.singletonList(valid),
                sARepeat.ledger, EscStopPolicy.TRIGGER_ACTIVITY);
        eq(sB1.revoked, true, "double Esc at 600ms must revoke immediately");
        ok(sB1.receipt != null, "double Esc must emit structured audit receipt");
        eq(sB1.receipt.event, "ephemeral-revoked-enrolled-preserved", "enrolled preserved event");
        eq(sB1.receipt.reason, "esc-x2", "receipt reason esc-x2");
        eq(sB1.receipt.scope, "ephemeral-lease", "receipt scope ephemeral-lease");
        eq(sB1.receipt.trigger, "esc-x2", "receipt trigger esc-x2");
        eq(sB1.receipt.preservedEnrolledCount, 1, "enrolled count recorded");
        eq(sB1.receipt.revokedEphemeralCount, 1, "revoked ephemeral count recorded");
        ok(sB1.receipt.receiptSha256.matches("^[0-9a-f]{64}$"), "receipt digest is 64-hex");
        eq(sB1.plan.clearAllDebuggingKeys, false, "enrolled valid keeps debugging keys");
        eq(sB1.plan.preserveWirelessDebugging, true, "enrolled valid keeps wifi debugging");
        ok(LeaseAuditLedger.verifyChain(sB1.ledger), "Esc x2 ledger chain verifies");

        // Immediate 3rd Esc after trigger must NOT re-trigger
        EscStopPolicy.Outcome sBReset = EscStopPolicy.handleKeyEventAndRevoke(
                policyDet, true, 0, 111, 0, 1650L, now + 650L,
                Collections.singletonList(fpEphemeral), Collections.<EnrolledControllerPolicy.ControllerRecord>emptyList(),
                sB1.ledger, EscStopPolicy.TRIGGER_ACTIVITY);
        eq(sBReset.revoked, false, "detector reset prevents 3rd Esc re-trigger");

        // Scenario B2: double Esc within window with 0 enrolled -> fail-closed full wipe + receipt
        EscStopPolicy.Outcome sB2 = EscStopPolicy.handleKeyEventAndRevoke(
                policyDet, true, 0, 111, 0, 2000L, now + 1000L,
                Collections.singletonList(fpEphemeral), Collections.<EnrolledControllerPolicy.ControllerRecord>emptyList(),
                sB1.ledger, EscStopPolicy.TRIGGER_ACTIVITY);
        eq(sB2.revoked, true, "double Esc with 0 enrolled must revoke");
        eq(sB2.receipt.event, "all-revoked", "0 enrolled event is all-revoked");
        eq(sB2.plan.clearAllDebuggingKeys, true, "0 enrolled fails closed to clearAllDebuggingKeys");
        eq(sB2.plan.preserveWirelessDebugging, false, "0 enrolled disables wireless debugging");
        ok(LeaseAuditLedger.verifyChain(sB2.ledger), "0 enrolled chain verifies");

        // Scenario C: double Esc outside window (601ms) -> no revoke, no receipt; intervening key resets
        policyDet.reset();
        EscStopPolicy.handleKeyEventAndRevoke(
                policyDet, true, 0, 111, 0, 3000L, now + 2000L,
                Collections.singletonList(fpEphemeral), Collections.<EnrolledControllerPolicy.ControllerRecord>emptyList(),
                baseLedger, EscStopPolicy.TRIGGER_ACTIVITY);
        EscStopPolicy.Outcome sC = EscStopPolicy.handleKeyEventAndRevoke(
                policyDet, true, 0, 111, 0, 3601L, now + 2601L,
                Collections.singletonList(fpEphemeral), Collections.<EnrolledControllerPolicy.ControllerRecord>emptyList(),
                baseLedger, EscStopPolicy.TRIGGER_ACTIVITY);
        eq(sC.revoked, false, "double Esc at 601ms must not revoke");
        eq(sC.receipt, null, "double Esc outside window must not emit receipt");
        eq(sC.ledger.size(), 1, "outside window must not append audit entry");
        EscStopPolicy.handleKeyEventAndRevoke(
                policyDet, true, 0, 4, 0, 3700L, now + 2700L,
                Collections.singletonList(fpEphemeral), Collections.<EnrolledControllerPolicy.ControllerRecord>emptyList(),
                baseLedger, EscStopPolicy.TRIGGER_ACTIVITY);
        EscStopPolicy.Outcome sCInterv = EscStopPolicy.handleKeyEventAndRevoke(
                policyDet, true, 0, 111, 0, 3800L, now + 2800L,
                Collections.singletonList(fpEphemeral), Collections.<EnrolledControllerPolicy.ControllerRecord>emptyList(),
                baseLedger, EscStopPolicy.TRIGGER_ACTIVITY);
        eq(sCInterv.revoked, false, "Esc after intervening key must not revoke");

        // Scenario D: inactive lease -> strict no-op, no receipt, and resets pending pre-lease tap
        policyDet.reset();
        EscStopPolicy.handleKeyEventAndRevoke(
                policyDet, true, 0, 111, 0, 4000L, now + 3000L,
                Collections.singletonList(fpEphemeral), Collections.<EnrolledControllerPolicy.ControllerRecord>emptyList(),
                baseLedger, EscStopPolicy.TRIGGER_ACTIVITY);
        EscStopPolicy.Outcome sDInactive = EscStopPolicy.handleKeyEventAndRevoke(
                policyDet, false, 0, 111, 0, 4200L, now + 3200L,
                Collections.singletonList(fpEphemeral), Collections.<EnrolledControllerPolicy.ControllerRecord>emptyList(),
                baseLedger, EscStopPolicy.TRIGGER_ACTIVITY);
        eq(sDInactive.revoked, false, "inactive lease must be a no-op");
        eq(sDInactive.receipt, null, "inactive lease must not emit receipt");
        eq(sDInactive.ledger.size(), 1, "inactive lease must not append audit entry");
        EscStopPolicy.Outcome sDAfterReactivate = EscStopPolicy.handleKeyEventAndRevoke(
                policyDet, true, 0, 111, 0, 4400L, now + 3400L,
                Collections.singletonList(fpEphemeral), Collections.<EnrolledControllerPolicy.ControllerRecord>emptyList(),
                baseLedger, EscStopPolicy.TRIGGER_ACTIVITY);
        eq(sDAfterReactivate.revoked, false, "single Esc after lease reactivation must not pair with pre-lease tap");

        // Broadcast sender authorization checks (fail-closed against arbitrary third-party packages)
        eq(EscStopPolicy.isAuthorizedBroadcastSender("network.itonami.app", 10123, 10050), true, "itonami authorized");
        eq(EscStopPolicy.isAuthorizedBroadcastSender("network.awai.agentaccess", 10050, 10050), true, "self uid authorized");
        eq(EscStopPolicy.isAuthorizedBroadcastSender(null, 0, 10050), true, "root uid authorized");
        eq(EscStopPolicy.isAuthorizedBroadcastSender(null, 1000, 10050), true, "system uid authorized");
        eq(EscStopPolicy.isAuthorizedBroadcastSender("com.android.shell", 2000, 10050), true, "shell uid authorized");
        eq(EscStopPolicy.isAuthorizedBroadcastSender("com.evil.app", 10999, 10050), false, "3p package denied");
        eq(EscStopPolicy.isAuthorizedBroadcastSender(null, -1, 10050), false, "unknown sender denied");
        eq(EscStopPolicy.isAuthorizedBroadcastSender(null, 10999, -1), false, "invalid selfUid denied");

        EscStopPolicy.Outcome bDenied = EscStopPolicy.handleBroadcastStop(
                EscStopPolicy.ACTION_ESC_X2_STOP, "com.evil.app", 10999, 10050, true, now + 5000L, 5000L,
                Collections.singletonList(fpEphemeral), Collections.<EnrolledControllerPolicy.ControllerRecord>emptyList(), baseLedger);
        eq(bDenied.revoked, false, "unauthorized broadcast must fail closed");
        eq(bDenied.receipt, null, "unauthorized broadcast must not emit receipt");
        EscStopPolicy.Outcome bInactive = EscStopPolicy.handleBroadcastStop(
                EscStopPolicy.ACTION_ESC_X2_STOP, "network.itonami.app", 10123, 10050, false, now + 5000L, 5000L,
                Collections.singletonList(fpEphemeral), Collections.<EnrolledControllerPolicy.ControllerRecord>emptyList(), baseLedger);
        eq(bInactive.revoked, false, "authorized broadcast on inactive lease is no-op");
        EscStopPolicy.Outcome bOk = EscStopPolicy.handleBroadcastStop(
                EscStopPolicy.ACTION_ESC_X2_STOP, "network.itonami.app", 10123, 10050, true, now + 5000L, 5000L,
                Arrays.asList(fpEnrolled, fpEphemeral), Collections.singletonList(valid), baseLedger);
        eq(bOk.revoked, true, "authorized broadcast on active lease revokes");
        eq(bOk.receipt.trigger, "accessibility-esc-x2", "broadcast trigger recorded");
        eq(bOk.receipt.reason, "esc-x2", "broadcast reason esc-x2");
        ok(LeaseAuditLedger.verifyChain(bOk.ledger), "broadcast receipt chain verifies");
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
      "EscStopPolicy.java",
      "LeaseAuditLedger.java",
    ].map((f) => path.join(SRC_PKG, f));
    execFileSync("javac", ["--release", "8", "-encoding", "UTF-8", "-d", dir, ...sources, testSrc], { stdio: "pipe" });
    const out = execFileSync("java", ["-cp", dir, "network.awai.agentaccess.AgentAccessLogicTest"], { encoding: "utf8" });
    assert.match(out, /AGENT_ACCESS_LOGIC_OK/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("EscStopReceiver compiles against android-37.0 android.jar", (t) => {
  const sdkHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || path.join(homedir(), "Library/Android/sdk");
  const androidJar = path.join(sdkHome, "platforms/android-37.0/android.jar");
  if (spawnSync("javac", ["-version"], { stdio: "ignore" }).status !== 0 || !existsSync(androidJar)) {
    t.skip("javac or android-37.0 android.jar unavailable");
    return;
  }
  const dir = mkdtempSync(path.join(tmpdir(), "awai-aa-sdk37-"));
  try {
    const stub = path.join(dir, "AgentLease.java");
    writeFileSync(
      stub,
      [
        "package network.awai.agentaccess;",
        "import android.content.Context;",
        "final class AgentLease {",
        "    static boolean active(Context c) { return false; }",
        "    static void revokeEphemeral(Context c, String reason, String trigger) {}",
        "}",
      ].join("\n"),
      "utf8",
    );
    const sources = [
      "EscStopReceiver.java",
      "EscStopPolicy.java",
      "EscDoubleTapDetector.java",
      "EnrolledControllerPolicy.java",
      "LeaseAuditLedger.java",
    ].map((f) => path.join(SRC_PKG, f));
    execFileSync("javac", ["--release", "8", "-encoding", "UTF-8", "-cp", androidJar, "-d", dir, ...sources, stub], { stdio: "pipe" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AwaiAgentAccess privapp allowlist stays minimal and overlay patch guards system_ext + MODE_DEFAULT", () => {
  const manifest = readFileSync(path.join(AGENT_ACCESS, "AndroidManifest.xml"), "utf8");
  const privapp = readFileSync(path.join(AGENT_ACCESS, "privapp_allowlist_network.awai.agentaccess.xml"), "utf8");
  const patch = readFileSync(path.join(PC_AB, "patches/frameworks-base-agent-access-overlay.patch"), "utf8");
  const overlaySvc = readFileSync(path.join(SRC_PKG, "LeaseOverlayService.java"), "utf8");
  const escReceiver = readFileSync(path.join(SRC_PKG, "EscStopReceiver.java"), "utf8");
  const repoRoot = path.resolve(PC_AB, "../../..");
  const itonamiAndroid = path.join(repoRoot, "apps/itonami/src-tauri/gen/android/app/src/main");
  const itonamiManifest = readFileSync(path.join(itonamiAndroid, "AndroidManifest.xml"), "utf8");
  const itonamiA11yXml = readFileSync(path.join(itonamiAndroid, "res/xml/screen_navigation.xml"), "utf8");
  const itonamiNavKt = readFileSync(path.join(itonamiAndroid, "java/network/itonami/app/ScreenNavigationService.kt"), "utf8");

  assert.match(manifest, /android:versionCode="4"/);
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

  assert.match(overlaySvc, /FLAG_NOT_FOCUSABLE/);
  assert.match(overlaySvc, /FLAG_NOT_TOUCH_MODAL/);
  assert.match(overlaySvc, /if \(!leaseActive\)/);
  assert.match(overlaySvc, /if \(!Settings\.canDrawOverlays\(this\)\)\s*\{\s*detachBar\("unavailable-no-overlay-permission"\);/);
  assert.match(overlaySvc, /if \(mBar == null\)\s*\{\s*attachBar\(\);\s*\}/);
  assert.match(escReceiver, /EscStopPolicy\.isAuthorizedBroadcastSender/);
  assert.match(escReceiver, /AgentLease\.active\(context\)/);

  assert.match(itonamiA11yXml, /flagRequestFilterKeyEvents/);
  assert.match(itonamiA11yXml, /android:canRequestFilterKeyEvents="true"/);
  assert.match(itonamiA11yXml, /android:canRetrieveWindowContent="true"/);
  assert.match(itonamiA11yXml, /android:canTakeScreenshot="true"/);
  assert.match(itonamiManifest, /<package\s+android:name="network\.awai\.agentaccess"\s*\/>/);
  assert.match(itonamiManifest, /network\.awai\.agentaccess\.action\.ESC_X2_STOP/);
  assert.match(itonamiNavKt, /EscDoubleTapPolicy/);
  assert.match(itonamiNavKt, /setClassName\(/);
  assert.match(itonamiNavKt, /setShareIdentityEnabled\(true\)/);
  assert.match(itonamiNavKt, /override fun onKeyEvent\(event: KeyEvent\?\): Boolean \{[\s\S]*?return false\s*\}/);
});
