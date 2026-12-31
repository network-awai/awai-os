package network.awai.hataraku.core;

import java.util.List;
import java.util.Map;

/** The signed records of `ai-server-records.mts`, made and read here byte for byte as the ontology does. */
public final class Records {
    private Records() {}
    public static final String POLICY = "ai-server-loop.1", UNIT = "EN", LEDGER = "anvil:31337";
    public static final long CHAIN = 31337, OFFER_SEC = 86_400, SIGNED_WITHIN_SEC = 600;
    /** What the ledger keeps of each job in percent, and how long the asker has to confirm. test/vectors.json holds them to the ledger. */
    public static final long FEE_PERCENT = 10, ANSWER_SEC = 86_400;

    /** Signs with the key of the machine. */
    public interface Signer { String did(); String sign(byte[] payload); }

    public static byte[] messagePayload(Map<String, Object> body) { return lined("awai.ai-server-loop.message.v1", body); }
    public static byte[] receiptPayload(Map<String, Object> body) { return lined("awai.economy.work-receipt.v1", body); }
    public static byte[] payeePayload(Map<String, Object> binding) {
        Map<String, Object> b = Json.of();
        for (String k : List.of("providerDid", "payeeDid", "unit", "ledger", "validUntil")) b.put(k, binding.get(k));
        return lined("awai.economy.payee-binding.v1", b);
    }
    private static byte[] lined(String domain, Map<String, Object> body) { return Crypto.utf8(domain + "\n" + Json.canonical(body)); }

    public static Map<String, Object> message(Signer by, String loop, long now, Map<String, Object> step) {
        Map<String, Object> body = Json.of("loop", loop, "at", Consent.iso(now), "nonce", Crypto.random(16), "step", step);
        return Json.of("kind", "message", "body", body, "did", by.did(), "sig", by.sign(messagePayload(body)));
    }
    public static String stepOf(Map<String, Object> record) {
        Map<String, Object> b = Json.map(record.get("body")), s = b == null ? null : Json.map(b.get("step"));
        return s == null ? null : Json.str(s, "type");
    }
    /** Links the machine to its owner. Both sign. */
    public static Map<String, Object> claim(Signer node, Consent.OwnerKey owner, String unit, long now) throws Exception {
        Map<String, Object> b = Json.of("nodeDid", node.did(), "account", Consent.accountOf(owner.point()), "boundAt", Consent.iso(now));
        byte[] p = Consent.payload("binding", b);
        b.put("nodeSig", node.sign(p));
        b.put("passkey", Consent.passkey(owner, p));
        return Json.of("kind", "claim", "unit", unit, "binding", b);
    }
    public static Map<String, Object> consent(Consent.OwnerKey owner, String unit, Map<String, Object> delegation, Map<String, Object> payee) throws Exception {
        Map<String, Object> d = Json.object(Json.canonical(delegation));
        d.put("passkey", Consent.passkey(owner, Consent.payload("delegation", delegation)));
        return Json.of("kind", "consent", "unit", unit, "delegation", d, "payee", payee);
    }
    public static Map<String, Object> wallet(Consent.OwnerKey owner, String unit, String node, Map<String, Object> wallet, Map<String, Object> payee, long now) throws Exception {
        Map<String, Object> c = Json.of("account", Consent.accountOf(owner.point()), "nodeDid", node, "wallet", wallet, "issuedAt", Consent.iso(now));
        c.put("passkey", Consent.passkey(owner, Consent.payload("wallet", c)));
        return Json.of("kind", "wallet", "unit", unit, "change", c, "payee", payee);
    }
    /** Going on after the owner's own pause takes the owner's signature again. */
    public static Map<String, Object> resume(Consent.OwnerKey owner, String unit, String node, long offerUntil, long now) throws Exception {
        Map<String, Object> o = Json.of("account", Consent.accountOf(owner.point()), "nodeDid", node, "order", "resume", "offerUntil", Consent.iso(offerUntil), "issuedAt", Consent.iso(now));
        o.put("passkey", Consent.passkey(owner, Consent.payload("order", o)));
        return Json.of("kind", "order", "unit", unit, "order", o);
    }
    /** Says that the account `payee` is paid for the work of this machine. Both keys sign. */
    public static Map<String, Object> payee(Signer node, Signer payee, long until) {
        Map<String, Object> b = Json.of("providerDid", node.did(), "payeeDid", payee.did(), "unit", UNIT, "ledger", LEDGER, "validUntil", Consent.iso(until));
        byte[] p = payeePayload(b);
        b.put("providerSig", node.sign(p));
        b.put("payeeSig", payee.sign(p));
        return b;
    }
    public static String receiptId(Map<String, Object> body) { return Crypto.sha256Hex(receiptPayload(body)); }

    /** Why the machine takes nothing new just now (`againstWorkingNow`). `reading` has powerW, tempC, osHeat and personIsUsingIt. */
    public static List<String> againstWorkingNow(Map<String, Object> terms, String model, Map<String, Object> reading, long now) {
        java.util.ArrayList<String> no = new java.util.ArrayList<>();
        if (!(terms.get("runs") instanceof List<?> runs) || !runs.contains(model)) no.add("not-allowed-to-run");
        Map<String, Object> h = Json.map(terms.get("hours")), w = Json.map(reading.get("powerW"));
        if (h != null) {
            long m = Math.floorMod(now / 60 + Json.num(h, "utcOffsetMinutes", 0), 1440L), from = Json.num(h, "from", 0), to = Json.num(h, "to", 0);
            if (from < to ? m < from || m >= to : m < from && m >= to) no.add("outside-the-hours");
        }
        if (Boolean.TRUE.equals(reading.get("personIsUsingIt"))) no.add("user-is-active");
        if (w == null) no.add("power-not-measured"); else if (Json.num(w, "watt", Long.MAX_VALUE) > Json.num(terms, "maxPowerW", 0)) no.add("over-the-power-limit");
        String heat = Json.str(reading, "osHeat");
        // Without an agreed temperature only the warning of the system counts.
        boolean degrees = terms.get("maxTempC") != null && reading.get("tempC") != null;
        if (!degrees && heat == null) no.add("heat-not-measured");
        else if (degrees && Json.num(reading, "tempC", Long.MAX_VALUE) >= Json.num(terms, "maxTempC", 0) || heat != null && !List.of("none", "light").contains(heat)) no.add("over-the-heat-limit");
        return no;
    }
}
