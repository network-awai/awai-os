/*
 * AWAI-4477 / AWAI-4581: pure-Java Esc x2 stop authorization and lease-revocation policy.
 *
 * Keeps zero Android framework imports so plain javac/java unit tests exercise:
 *   - authorized broadcast sender checks (network.itonami.app, self, root, system, shell),
 *   - inactive-lease no-op and pending-tap reset semantics,
 *   - single-Esc pass-through, double-Esc within/outside window, and
 *   - hash-chained ADR-0093-redacted audit receipt creation on revocation.
 */
package network.awai.agentaccess;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

final class EscStopPolicy {
    static final String ACTION_ESC_X2_STOP = "network.awai.agentaccess.action.ESC_X2_STOP";
    static final String ITONAMI_PACKAGE = "network.itonami.app";
    static final int ROOT_UID = 0;
    static final int SYSTEM_UID = 1000;
    static final int SHELL_UID = 2000;
    static final String REASON_ESC_X2 = "esc-x2";
    static final String SCOPE_EPHEMERAL = "ephemeral-lease";
    static final String TRIGGER_ACTIVITY = "esc-x2";
    static final String TRIGGER_ACCESSIBILITY = "accessibility-esc-x2";

    static final class Outcome {
        final boolean revoked;
        final EnrolledControllerPolicy.RevocationPlan plan;
        final List<LeaseAuditLedger.Entry> ledger;
        final LeaseAuditLedger.Entry receipt;

        Outcome(
                boolean revoked,
                EnrolledControllerPolicy.RevocationPlan plan,
                List<LeaseAuditLedger.Entry> ledger,
                LeaseAuditLedger.Entry receipt) {
            this.revoked = revoked;
            this.plan = plan;
            this.ledger = ledger;
            this.receipt = receipt;
        }
    }

    /** The only service that hears Esc in every window; AccessibilityServiceInfo.getId() of it. */
    static final String ESC_SERVICE = ITONAMI_PACKAGE + "/.ScreenNavigationService";

    private EscStopPolicy() {}

    /** The line on the bar and in the notification. It speaks of Esc only while ESC_SERVICE is running. */
    static String leaseLine(String remaining, String escHint, List<String> runningServices) {
        return runningServices.contains(ESC_SERVICE) ? remaining + " \u00b7 " + escHint : remaining;
    }

    /**
     * Fails closed: only network.itonami.app (via shareIdentityEnabled), self, root, system, or
     * shell may dispatch ESC_X2_STOP to the exported stop-only receiver.
     */
    static boolean isAuthorizedBroadcastSender(String sentFromPackage, int sentFromUid, int selfUid) {
        if (ITONAMI_PACKAGE.equals(sentFromPackage)) {
            return true;
        }
        if (selfUid >= 0 && sentFromUid == selfUid) {
            return true;
        }
        return sentFromUid == ROOT_UID || sentFromUid == SYSTEM_UID || sentFromUid == SHELL_UID;
    }

    /**
     * Evaluates a key event against the double-Esc detector only while a lease is active.
     * Clears any stale pending Esc tap whenever the lease is inactive.
     */
    static boolean evaluateKeyEvent(
            EscDoubleTapDetector detector,
            boolean leaseActive,
            int action,
            int keyCode,
            int repeatCount,
            long eventElapsedMs) {
        if (!leaseActive) {
            detector.reset();
            return false;
        }
        return detector.onKeyEvent(action, keyCode, repeatCount, eventElapsedMs);
    }

    static Outcome handleKeyEventAndRevoke(
            EscDoubleTapDetector detector,
            boolean leaseActive,
            int action,
            int keyCode,
            int repeatCount,
            long eventElapsedMs,
            long nowWallMs,
            List<String> pairedFingerprints,
            List<EnrolledControllerPolicy.ControllerRecord> enrolled,
            List<LeaseAuditLedger.Entry> existingLedger,
            String trigger) {
        if (!evaluateKeyEvent(detector, leaseActive, action, keyCode, repeatCount, eventElapsedMs)) {
            return new Outcome(false, null, copyOrEmpty(existingLedger), null);
        }
        return revokeWithReceipt(
                nowWallMs, eventElapsedMs, pairedFingerprints, enrolled, existingLedger, trigger);
    }

    static Outcome handleBroadcastStop(
            String action,
            String sentFromPackage,
            int sentFromUid,
            int selfUid,
            boolean leaseActive,
            long nowWallMs,
            long nowElapsedMs,
            List<String> pairedFingerprints,
            List<EnrolledControllerPolicy.ControllerRecord> enrolled,
            List<LeaseAuditLedger.Entry> existingLedger) {
        if (!ACTION_ESC_X2_STOP.equals(action)
                || !isAuthorizedBroadcastSender(sentFromPackage, sentFromUid, selfUid)
                || !leaseActive) {
            return new Outcome(false, null, copyOrEmpty(existingLedger), null);
        }
        return revokeWithReceipt(
                nowWallMs, nowElapsedMs, pairedFingerprints, enrolled, existingLedger, TRIGGER_ACCESSIBILITY);
    }

    private static Outcome revokeWithReceipt(
            long nowWallMs,
            long nowElapsedMs,
            List<String> pairedFingerprints,
            List<EnrolledControllerPolicy.ControllerRecord> enrolled,
            List<LeaseAuditLedger.Entry> existingLedger,
            String trigger) {
        EnrolledControllerPolicy.RevocationPlan plan = EnrolledControllerPolicy.planRevocation(
                pairedFingerprints,
                enrolled,
                nowWallMs,
                EnrolledControllerPolicy.RevocationMode.EPHEMERAL_LEASE_ONLY);
        String event = plan.preserveWirelessDebugging
                ? "ephemeral-revoked-enrolled-preserved"
                : "all-revoked";
        List<LeaseAuditLedger.Entry> updated = LeaseAuditLedger.append(
                existingLedger,
                nowWallMs,
                nowElapsedMs,
                event,
                REASON_ESC_X2,
                SCOPE_EPHEMERAL,
                trigger,
                plan.preservedEnrolledFingerprints.size(),
                plan.fingerprintsToUnpair.size());
        LeaseAuditLedger.Entry receipt = updated.get(updated.size() - 1);
        return new Outcome(true, plan, updated, receipt);
    }

    private static List<LeaseAuditLedger.Entry> copyOrEmpty(List<LeaseAuditLedger.Entry> existingLedger) {
        if (existingLedger == null || existingLedger.isEmpty()) {
            return Collections.emptyList();
        }
        return Collections.unmodifiableList(new ArrayList<>(existingLedger));
    }
}
