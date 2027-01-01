package network.awai.hataraku.core;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Letters through the mailbox of ADR 0051 (`deploy/awai-mailbox/mailbox.mts`). The machine only ever calls out; nobody can
 * call it. A letter is signed by its sender for one receiver and then sealed to that receiver, so the mailbox sees
 * neither the text nor who wrote it. The mailbox may hand out a letter twice, in another order or never: whoever reads must
 * expect that.
 */
public final class Mail {
    public static final int MAX_LETTER = 64 * 1024, MAX_LINE = MAX_LETTER + 4096;
    private static final Pattern TOPIC = Pattern.compile("[0-9a-f]{32}"), LETTER = Pattern.compile("[A-Za-z0-9_-]{64," + MAX_LETTER + "}");

    /** Where a party reads its letters: the topic and the raw X25519 key letters are sealed to. */
    public record Box(String topic, byte[] key) {
        public static Box of(Map<String, Object> m) {
            String t = m == null ? null : Json.str(m, "topic"), k = m == null ? null : Json.str(m, "key");
            if (t == null || !TOPIC.matcher(t).matches() || k == null || !k.matches("[0-9a-f]{64}")) throw new IllegalArgumentException("not-a-mailbox");
            return new Box(t, Crypto.unhex(k));
        }
        public Map<String, Object> json() { return Json.of("topic", topic, "key", Crypto.hex(key)); }
    }
    public record Letter(String from, Map<String, Object> body) { public String kind() { return Json.str(body, "kind"); } }

    private static byte[] info(String topic) { return Crypto.utf8("awai.agent-server.mail.v1 " + topic); }
    private static byte[] signed(Map<String, Object> body) { return Crypto.utf8("awai.agent-server.mail.v1\n" + Json.canonical(body)); }

    public static String seal(Records.Signer from, Box to, Map<String, Object> body) {
        Map<String, Object> b = Json.object(Json.canonical(body));
        b.put("to", to.topic());
        String s = Crypto.b64u(Hpke.seal(to.key(), info(to.topic()), Crypto.utf8(Json.canonical(Json.of("body", b, "did", from.did(), "sig", from.sign(signed(b)))))));
        if (s.length() > MAX_LETTER) throw new IllegalArgumentException("letter-too-long");
        return s;
    }
    /** Null for everything that is not a letter to this box with a good signature. */
    public static Letter open(Hpke.Pair own, String topic, String sealed) {
        if (sealed == null || !LETTER.matcher(sealed).matches()) return null;
        try {
            byte[] plain = Hpke.open(own, info(topic), Crypto.unb64u(sealed));
            if (plain == null) return null;
            Map<String, Object> m = Json.object(new String(plain, StandardCharsets.UTF_8)), b = Json.map(m.get("body"));
            String did = Json.str(m, "did");
            return b != null && topic.equals(Json.str(b, "to")) && Crypto.signedBy(did, signed(b), Json.str(m, "sig")) ? new Letter(did, b) : null;
        } catch (RuntimeException e) { return null; }
    }

    // ---------------------------------------------------------------- the way there

    private final String origin;
    private volatile HttpURLConnection reading;
    /** @param mayBeHere whether `http://127.0.0.1` is allowed as well, for tests on a virtual device */
    public Mail(String origin, boolean mayBeHere) {
        if (!origin.matches("https://[a-z0-9.-]+") && !(mayBeHere && origin.matches("http://127\\.0\\.0\\.1:\\d{1,5}"))) throw new IllegalArgumentException("not-a-mailbox-address");
        this.origin = origin;
    }
    private HttpURLConnection to(String path, int readTimeout) throws IOException {
        HttpURLConnection c = (HttpURLConnection) URI.create(origin + path).toURL().openConnection();
        c.setInstanceFollowRedirects(false);
        c.setUseCaches(false);
        c.setConnectTimeout(15_000);
        c.setReadTimeout(readTimeout);
        return c;
    }
    /** @param until unix seconds after which the mailbox drops the letter; it keeps none longer than an hour */
    public void post(String topic, String sealed, long until) throws IOException {
        HttpURLConnection c = to("/" + topic, 15_000);
        try {
            c.setRequestMethod("POST");
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "text/plain");
            c.setRequestProperty("x-expires", Long.toString(until));
            byte[] b = Crypto.utf8(sealed);
            c.setFixedLengthStreamingMode(b.length);
            try (OutputStream out = c.getOutputStream()) { out.write(b); }
            if (c.getResponseCode() != 200) throw new IOException("mailbox-said-" + c.getResponseCode());
        } finally { c.disconnect(); }
    }
    public interface Reader { void on(String sealed); }
    /** Reads until the mailbox ends the stream (every 15 minutes), the line breaks or {@link #close} is called. */
    public void read(String topic, Runnable open, Reader reader) throws IOException {
        HttpURLConnection c = reading = to("/" + topic + "/json", 90_000);
        try (InputStream in = c.getResponseCode() == 200 ? new java.io.BufferedInputStream(c.getInputStream()) : null) {
            if (in == null) throw new IOException("mailbox-said-" + c.getResponseCode());
            open.run();
            java.io.ByteArrayOutputStream line = new java.io.ByteArrayOutputStream();
            for (int b; (b = in.read()) >= 0; ) {
                if (b != '\n') { if (line.size() >= MAX_LINE) throw new IOException("line-too-long"); line.write(b); continue; }
                String l = line.toString("UTF-8");
                line.reset();
                if (l.isBlank()) continue;
                Map<String, Object> e;
                try { e = Json.object(l); } catch (RuntimeException bad) { throw new IOException("not-a-mailbox"); }
                if ("message".equals(Json.str(e, "event")) && Json.str(e, "message") != null) reader.on(Json.str(e, "message"));
            }
        } finally { reading = null; c.disconnect(); }
    }
    public void close() { HttpURLConnection c = reading; if (c != null) c.disconnect(); }
}
