package network.awai.hataraku.core;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.List;
import java.util.Map;

/** One question to the model engine: which fields may reach it, and how the answer comes back. */
public final class Chat {
    private Chat() {}
    public static final int MAX_BODY = 1 << 20;
    /** Of the OpenAI request only these go through. The engine knows more words (slots, files, adapters); nobody outside gets them. */
    private static final List<String> FIELDS = List.of("messages", "temperature", "top_p", "stop", "stream", "stream_options", "seed", "response_format", "tools", "tool_choice", "presence_penalty", "frequency_penalty", "chat_template_kwargs");

    /** A connection to an engine; closing it stops the answer. */
    public interface Line extends AutoCloseable { InputStream in() throws IOException; OutputStream out() throws IOException; @Override void close(); }
    public interface Engine { Line open() throws IOException; }

    public static byte[] request(Map<String, Object> asked, int maxTokens, boolean mayRemember) {
        if (!(asked.get("messages") instanceof List<?> l) || l.isEmpty()) throw new IllegalArgumentException("messages-needed");
        Map<String, Object> q = Json.of();
        for (String f : FIELDS) if (asked.containsKey(f)) q.put(f, asked.get(f));
        long n = Json.num(asked, "max_completion_tokens", Json.num(asked, "max_tokens", maxTokens));
        q.put("max_tokens", Math.max(1, Math.min(n, maxTokens)));
        // What one asker wrote must not make the next one's answer faster.
        q.put("cache_prompt", mayRemember);
        return Crypto.utf8(Json.text(q));
    }

    public record Answer(int status, Map<String, Object> body, String text, long tokensIn, long tokensOut) {}
    /** Asks for the whole answer at once. */
    public static Answer ask(Engine engine, byte[] request) throws IOException {
        try (Line c = engine.open()) {
            Http.request(c.out(), "POST", "/v1/chat/completions", request);
            Http.Head h = Http.head(c.in());
            if (h == null) throw new IOException("engine-gone");
            Map<String, Object> b = Json.object(new String(Http.body(c.in(), h, 8 << 20), java.nio.charset.StandardCharsets.UTF_8));
            String text = null;
            if (b.get("choices") instanceof List<?> l && !l.isEmpty()) text = Json.str(Json.map(Json.map(l.get(0)).get("message")), "content");
            Map<String, Object> u = Json.map(b.get("usage"));
            return new Answer(h.status(), b, text, Json.num(u, "prompt_tokens", -1), Json.num(u, "completion_tokens", -1));
        }
    }
    /** Hands the engine's answer on as it comes, for streams too. */
    public static void relay(Engine engine, byte[] request, OutputStream to) throws IOException {
        try (Line c = engine.open()) {
            Http.request(c.out(), "POST", "/v1/chat/completions", request);
            byte[] b = new byte[8192];
            for (int n; (n = c.in().read(b)) > 0; ) { to.write(b, 0, n); to.flush(); }
        }
    }
    /** Lets go of the last question and its answer. An engine keeps them otherwise until the next question comes. */
    public static boolean forget(Engine engine) {
        try (Line c = engine.open()) {
            Http.request(c.out(), "POST", "/slots/0?action=erase", new byte[] {'{', '}'});
            Http.Head h = Http.head(c.in());
            return h != null && h.status() == 200;
        } catch (IOException | RuntimeException e) { return false; }
    }
    public static boolean ready(Engine engine) {
        try (Line c = engine.open()) {
            Http.request(c.out(), "GET", "/health", new byte[0]);
            Http.Head h = Http.head(c.in());
            return h != null && h.status() == 200;
        } catch (IOException | RuntimeException e) { return false; }
    }
}
