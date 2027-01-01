package network.awai.hataraku.core;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * JSON as the ontology signs it (`canonicalJson` in network-awai-apex): keys sorted by UTF-16 unit, no spaces, whole numbers
 * only. A document with a repeated key, trailing text or a number that is not a safe whole number cannot be signed or
 * checked, because two readers could understand it differently. Other numbers are kept as written, for the model's request.
 */
public final class Json {
    /** A number that is not a safe whole number, as written. */
    public record Raw(String text) {}
    private static final long SAFE = (1L << 53) - 1;
    private static final int MAX_DEPTH = 32;

    private final String s;
    private int at;
    private Json(String s) { this.s = s; }

    public static Object parse(String text) {
        Json p = new Json(text);
        Object v = p.value(0);
        p.space();
        if (p.at != text.length()) throw bad();
        return v;
    }
    @SuppressWarnings("unchecked")
    public static Map<String, Object> object(String text) {
        Object v = parse(text);
        if (!(v instanceof Map)) throw bad();
        return (Map<String, Object>) v;
    }
    private static IllegalArgumentException bad() { return new IllegalArgumentException("not-json"); }
    private void space() { while (at < s.length() && " \t\r\n".indexOf(s.charAt(at)) >= 0) at++; }
    private char next() { if (at >= s.length()) throw bad(); return s.charAt(at++); }
    private boolean word(String w) { if (!s.startsWith(w, at)) return false; at += w.length(); return true; }

    private Object value(int depth) {
        if (depth > MAX_DEPTH) throw bad();
        space();
        if (at >= s.length()) throw bad();
        char c = s.charAt(at);
        if (c == '{') {
            at++;
            Map<String, Object> m = new LinkedHashMap<>();
            space();
            if (at < s.length() && s.charAt(at) == '}') { at++; return m; }
            while (true) {
                space();
                if (next() != '"') throw bad();
                String k = string();
                space();
                if (next() != ':') throw bad();
                Object v = value(depth + 1);
                if (m.containsKey(k)) throw new IllegalArgumentException("repeated-key");
                m.put(k, v);
                space();
                char e = next();
                if (e == '}') return m;
                if (e != ',') throw bad();
            }
        }
        if (c == '[') {
            at++;
            List<Object> l = new ArrayList<>();
            space();
            if (at < s.length() && s.charAt(at) == ']') { at++; return l; }
            while (true) {
                l.add(value(depth + 1));
                space();
                char e = next();
                if (e == ']') return l;
                if (e != ',') throw bad();
            }
        }
        if (c == '"') { at++; return string(); }
        if (word("true")) return Boolean.TRUE;
        if (word("false")) return Boolean.FALSE;
        if (word("null")) return null;
        return number();
    }
    private Object number() {
        int from = at;
        while (at < s.length() && "+-.0123456789eE".indexOf(s.charAt(at)) >= 0) at++;
        String t = s.substring(from, at);
        if (!t.matches("-?(0|[1-9][0-9]*)(\\.[0-9]+)?([eE][+-]?[0-9]+)?")) throw bad();
        if (t.matches("0|-?[1-9][0-9]{0,15}")) { long n = Long.parseLong(t); if (Math.abs(n) <= SAFE) return n; }
        return new Raw(t);
    }
    private String string() {
        StringBuilder b = new StringBuilder();
        while (true) {
            char c = next();
            if (c == '"') return b.toString();
            if (c < 0x20) throw bad();
            if (c != '\\') { b.append(c); continue; }
            char e = next();
            int i = "\"\\/bfnrt".indexOf(e);
            if (i >= 0) { b.append("\"\\/\b\f\n\r\t".charAt(i)); continue; }
            if (e != 'u' || at + 4 > s.length() || !s.substring(at, at + 4).matches("[0-9a-fA-F]{4}")) throw bad();
            b.append((char) Integer.parseInt(s.substring(at, at + 4), 16));
            at += 4;
        }
    }

    /** The form that is signed. Throws when the value has none. */
    public static String canonical(Object v) { StringBuilder b = new StringBuilder(); write(b, v, true); return b.toString(); }
    /** The same text, with numbers as they were written. Never signed. */
    public static String text(Object v) { StringBuilder b = new StringBuilder(); write(b, v, false); return b.toString(); }

    private static void write(StringBuilder b, Object v, boolean strict) {
        if (v == null || v instanceof Boolean) b.append(v);
        else if (v instanceof String t) quote(b, t);
        else if (v instanceof Integer || v instanceof Long) {
            long n = ((Number) v).longValue();
            if (Math.abs(n) > SAFE) throw new IllegalArgumentException("not-a-safe-number");
            b.append(n);
        } else if (v instanceof Raw r && !strict) b.append(r.text());
        else if (v instanceof Map<?, ?> m) {
            Map<String, Object> sorted = new TreeMap<>();
            for (Map.Entry<?, ?> e : m.entrySet()) sorted.put((String) e.getKey(), e.getValue());
            String sep = "{";
            if (sorted.isEmpty()) b.append('{');
            for (Map.Entry<String, Object> e : sorted.entrySet()) { b.append(sep); quote(b, e.getKey()); b.append(':'); write(b, e.getValue(), strict); sep = ","; }
            b.append('}');
        } else if (v instanceof List<?> l) {
            b.append('[');
            for (int i = 0; i < l.size(); i++) { if (i > 0) b.append(','); write(b, l.get(i), strict); }
            b.append(']');
        } else throw new IllegalArgumentException("no-canonical-form");
    }
    /** As `JSON.stringify` writes it: a half of a surrogate pair standing alone is escaped, everything else above 0x1f stays. */
    private static void quote(StringBuilder b, String t) {
        b.append('"');
        for (int i = 0; i < t.length(); i++) {
            char c = t.charAt(i);
            int k = "\"\\\b\f\n\r\t".indexOf(c);
            if (k >= 0) b.append('\\').append("\"\\bfnrt".charAt(k));
            else if (c < 0x20) b.append(String.format("\\u%04x", (int) c));
            else if (Character.isHighSurrogate(c) && i + 1 < t.length() && Character.isLowSurrogate(t.charAt(i + 1))) b.append(c).append(t.charAt(++i));
            else if (Character.isSurrogate(c)) b.append(String.format("\\u%04x", (int) c));
            else b.append(c);
        }
        b.append('"');
    }

    @SuppressWarnings("unchecked")
    public static Map<String, Object> map(Object v) { return v instanceof Map ? (Map<String, Object>) v : null; }
    public static String str(Map<String, Object> m, String k) { return m != null && m.get(k) instanceof String t ? t : null; }
    public static long num(Map<String, Object> m, String k, long otherwise) { return m != null && m.get(k) instanceof Long n ? n : otherwise; }
    /** `of("a", 1, "b", "x")`; a value may be null. */
    public static Map<String, Object> of(Object... kv) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i < kv.length; i += 2) m.put((String) kv[i], kv[i + 1]);
        return m;
    }
}
