/*
 * AWAI-4477 / AWAI-4581: bounded, hash-chained, ADR-0093-redacted lease audit ledger.
 *
 * Stores only metadata (seq, timestamps, event, reason, scope, trigger, counts, prev/receipt SHA-256).
 * Strictly strips/redacts any 6-digit pairing code, IPv4:port, op:// reference, or private key marker
 * before hashing or persisting. Zero Android framework imports so plain javac/java tests verify it.
 */
package network.awai.agentaccess;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.regex.Pattern;

final class LeaseAuditLedger {
    static final String SCHEMA = "awai.agent-access-audit.v1";
    static final int MAX_ENTRIES = 64;
    static final String GENESIS_HASH = "0000000000000000000000000000000000000000000000000000000000000000";

    private static final Pattern SIX_DIGIT_RE = Pattern.compile("(?<!\\d)\\d{6}(?!\\d)");
    private static final Pattern IPV4_PORT_RE = Pattern.compile("\\b\\d{1,3}(?:\\.\\d{1,3}){3}:\\d{1,5}\\b");
    private static final Pattern OP_URI_RE = Pattern.compile("op://\\S+", Pattern.CASE_INSENSITIVE);
    private static final Pattern PRIVATE_KEY_RE = Pattern.compile("-----BEGIN[ A-Z0-9_-]*PRIVATE KEY-----", Pattern.CASE_INSENSITIVE);
    private static final Pattern SAFE_TOKEN_RE = Pattern.compile("[^a-zA-Z0-9._:/-]+");

    static final class Entry {
        final long seq;
        final long atWallMs;
        final long atElapsedMs;
        final String event;
        final String reason;
        final String scope;
        final String trigger;
        final int preservedEnrolledCount;
        final int revokedEphemeralCount;
        final String prevSha256;
        final String receiptSha256;

        Entry(
                long seq,
                long atWallMs,
                long atElapsedMs,
                String event,
                String reason,
                String scope,
                String trigger,
                int preservedEnrolledCount,
                int revokedEphemeralCount,
                String prevSha256,
                String receiptSha256) {
            this.seq = seq;
            this.atWallMs = atWallMs;
            this.atElapsedMs = atElapsedMs;
            this.event = event;
            this.reason = reason;
            this.scope = scope;
            this.trigger = trigger;
            this.preservedEnrolledCount = preservedEnrolledCount;
            this.revokedEphemeralCount = revokedEphemeralCount;
            this.prevSha256 = prevSha256;
            this.receiptSha256 = receiptSha256;
        }

        String canonicalPayload() {
            return SCHEMA + "|" + seq + "|" + atWallMs + "|" + atElapsedMs + "|"
                    + event + "|" + reason + "|" + scope + "|" + trigger + "|"
                    + preservedEnrolledCount + "|" + revokedEphemeralCount + "|" + prevSha256;
        }

        String serialize() {
            return canonicalPayload() + "|" + receiptSha256;
        }

        static Entry deserialize(String line) {
            if (line == null || line.isEmpty()) return null;
            String[] p = line.split("\\|", -1);
            if (p.length != 12 || !SCHEMA.equals(p[0])) return null;
            try {
                long seq = Long.parseLong(p[1]);
                long wall = Long.parseLong(p[2]);
                long elapsed = Long.parseLong(p[3]);
                int preserved = Integer.parseInt(p[8]);
                int revoked = Integer.parseInt(p[9]);
                Entry e = new Entry(seq, wall, elapsed, p[4], p[5], p[6], p[7], preserved, revoked, p[10], p[11]);
                if (!sha256Hex(e.canonicalPayload()).equals(e.receiptSha256)) {
                    return null;
                }
                return e;
            } catch (NumberFormatException ignored) {
                return null;
            }
        }
    }

    private LeaseAuditLedger() {}

    static String redactField(String raw, String fallback) {
        if (raw == null) return fallback;
        String s = raw.trim();
        if (s.isEmpty()) return fallback;
        if (PRIVATE_KEY_RE.matcher(s).find() || OP_URI_RE.matcher(s).find()) {
            return "redacted-secret";
        }
        s = IPV4_PORT_RE.matcher(s).replaceAll("redacted-endpoint");
        s = SIX_DIGIT_RE.matcher(s).replaceAll("redacted-code");
        s = SAFE_TOKEN_RE.matcher(s).replaceAll("-");
        if (s.length() > 64) s = s.substring(0, 64);
        return s.isEmpty() ? fallback : s;
    }

    static List<Entry> append(
            List<Entry> existing,
            long atWallMs,
            long atElapsedMs,
            String event,
            String reason,
            String scope,
            String trigger,
            int preservedEnrolledCount,
            int revokedEphemeralCount) {
        List<Entry> next = new ArrayList<>();
        if (existing != null) {
            next.addAll(existing);
        }
        String prevHash = next.isEmpty() ? GENESIS_HASH : next.get(next.size() - 1).receiptSha256;
        long nextSeq = next.isEmpty() ? 1L : next.get(next.size() - 1).seq + 1L;
        String safeEvent = redactField(event, "event");
        String safeReason = redactField(reason, "unknown");
        String safeScope = redactField(scope, "ephemeral-lease");
        String safeTrigger = redactField(trigger, "unknown");
        Entry temp = new Entry(
                nextSeq, atWallMs, atElapsedMs, safeEvent, safeReason, safeScope, safeTrigger,
                Math.max(0, preservedEnrolledCount), Math.max(0, revokedEphemeralCount), prevHash, "");
        String hash = sha256Hex(temp.canonicalPayload());
        next.add(new Entry(
                temp.seq, temp.atWallMs, temp.atElapsedMs, temp.event, temp.reason, temp.scope, temp.trigger,
                temp.preservedEnrolledCount, temp.revokedEphemeralCount, temp.prevSha256, hash));
        while (next.size() > MAX_ENTRIES) {
            next.remove(0);
        }
        return Collections.unmodifiableList(next);
    }

    static boolean verifyChain(List<Entry> entries) {
        if (entries == null || entries.isEmpty()) return true;
        for (int i = 0; i < entries.size(); i++) {
            Entry e = entries.get(i);
            if (!sha256Hex(e.canonicalPayload()).equals(e.receiptSha256)) {
                return false;
            }
            if (i > 0) {
                Entry prev = entries.get(i - 1);
                if (!prev.receiptSha256.equals(e.prevSha256) || e.seq != prev.seq + 1L) {
                    return false;
                }
            }
        }
        return true;
    }

    static String serializeAll(List<Entry> entries) {
        if (entries == null || entries.isEmpty()) return "";
        StringBuilder sb = new StringBuilder();
        for (Entry e : entries) {
            if (sb.length() > 0) sb.append('\n');
            sb.append(e.serialize());
        }
        return sb.toString();
    }

    static List<Entry> deserializeAll(String stored) {
        if (stored == null || stored.trim().isEmpty()) {
            return Collections.emptyList();
        }
        List<Entry> out = new ArrayList<>();
        for (String line : stored.split("\\r?\\n")) {
            Entry e = Entry.deserialize(line.trim());
            if (e != null) out.add(e);
        }
        return out;
    }

    static String sha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
            char[] hex = "0123456789abcdef".toCharArray();
            char[] out = new char[digest.length * 2];
            for (int i = 0; i < digest.length; i++) {
                int v = digest[i] & 0xff;
                out[i * 2] = hex[v >>> 4];
                out[i * 2 + 1] = hex[v & 0x0f];
            }
            return new String(out);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }
}
