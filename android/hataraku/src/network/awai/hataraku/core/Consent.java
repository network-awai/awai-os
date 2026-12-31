package network.awai.hataraku.core;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

/**
 * What the owner signed, checked again on every use (`Delegation` of contribution-floor.mts with the field `server`). The
 * signature is a WebAuthn assertion of the owner's key, so the ontology checks it with the function it has for passkeys.
 * The bytes say "present and verified" because the key they come from works only after the owner opened the screen lock
 * (`Keys.owner`); with another key they would be a lie, and nothing here can see the difference.
 */
public final class Consent {
    private Consent() {}
    public static final String RP_ID = "localhost", ORIGIN = "http://localhost";
    public static final long MAX_SEC = 90L * 86_400, SIGNED_WITHIN_SEC = 600;

    /** The bytes the owner's key signs, for a domain of contribution-floor.mts. */
    public static byte[] payload(String domain, Map<String, Object> body) {
        return Crypto.utf8(Json.canonical(Json.of("domain", "awai.contribution." + domain + ".v1", "body", body)));
    }
    public static Map<String, Object> unsigned(Map<String, Object> signed) {
        Map<String, Object> b = Json.object(Json.canonical(signed));
        b.remove("passkey");
        return b;
    }
    public static String accountOf(byte[] point) { return "account:p256:" + Crypto.sha256Hex(point); }

    /** Signs SHA-256 of what it gets, in DER, after the owner showed that they are there. */
    public interface OwnerKey { byte[] point(); byte[] sign(byte[] data) throws Exception; }
    public static Map<String, Object> passkey(OwnerKey key, byte[] payload) throws Exception {
        byte[] client = Crypto.utf8("{\"type\":\"webauthn.get\",\"challenge\":\"" + Crypto.b64u(Crypto.sha256(payload)) + "\",\"origin\":\"" + ORIGIN + "\"}");
        byte[] auth = Crypto.join(Crypto.sha256(Crypto.utf8(RP_ID)), new byte[] {5, 0, 0, 0, 0});
        byte[] sig = key.sign(Crypto.join(auth, Crypto.sha256(client)));
        return Json.of("accountKey", Crypto.b64u(key.point()), "rpId", RP_ID, "authenticatorData", Crypto.b64u(auth), "clientDataJSON", Crypto.b64u(client), "signature", Crypto.b64u(sig));
    }
    public static boolean signed(String account, byte[] payload, Map<String, Object> passkey) {
        try {
            byte[] key = Crypto.unb64u(Json.str(passkey, "accountKey")), auth = Crypto.unb64u(Json.str(passkey, "authenticatorData")), client = Crypto.unb64u(Json.str(passkey, "clientDataJSON"));
            Map<String, Object> c = Json.object(new String(client, StandardCharsets.UTF_8));
            return RP_ID.equals(Json.str(passkey, "rpId")) && accountOf(key).equals(account)
                && "webauthn.get".equals(Json.str(c, "type")) && Crypto.b64u(Crypto.sha256(payload)).equals(Json.str(c, "challenge")) && RP_ID.equals(URI.create(Json.str(c, "origin")).getHost())
                && auth.length >= 37 && (auth[32] & 5) == 5 && Arrays.equals(Arrays.copyOf(auth, 32), Crypto.sha256(Crypto.utf8(RP_ID)))
                && Crypto.p256Signed(key, Crypto.join(auth, Crypto.sha256(client)), Crypto.unb64u(Json.str(passkey, "signature")));
        } catch (RuntimeException e) { return false; }
    }

    /** Whole seconds in UTC, as ai-server-records.mts writes them. A time with a fraction is none. */
    public static long seconds(String iso) { try { return iso != null && iso.matches("\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ") ? Instant.parse(iso).getEpochSecond() : -1; } catch (RuntimeException e) { return -1; } }
    public static String iso(long seconds) { return Instant.ofEpochSecond(seconds).toString(); }

    /** Why this delegation does not hold now; empty when it does. `after` is the newest signature or stop that was taken. */
    public static List<String> against(Map<String, Object> d, String account, String node, long after, long now, boolean fresh) {
        java.util.ArrayList<String> no = new java.util.ArrayList<>();
        if (d == null || account == null) return List.of("no-signed-consent");
        long issued = seconds(Json.str(d, "issuedAt")), until = seconds(Json.str(d, "validUntil"));
        if (!account.equals(Json.str(d, "account"))) no.add("not-the-owner");
        if (!node.equals(Json.str(d, "nodeDid"))) no.add("other-machine");
        if (issued < 0 || until <= issued || until - issued > MAX_SEC) no.add("consent-too-long");
        if (now >= until) no.add("consent-ended");
        if (fresh && (issued > now || issued < now - SIGNED_WITHIN_SEC)) no.add("not-signed-now");
        if (fresh ? issued <= after : issued < after) no.add("signed-before-the-last-one");
        if (no.isEmpty() && !signed(account, payload("delegation", unsigned(d)), Json.map(d.get("passkey")))) no.add("no-signed-consent");
        return no;
    }
}
