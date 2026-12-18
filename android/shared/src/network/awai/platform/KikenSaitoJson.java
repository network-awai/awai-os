package network.awai.platform;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Minimal strict RFC 8259 JSON parser, canonical ECMAScript-compatible serializer, and SHA-256
 * helper for Awai OS Kiken-Saito snapshot integrity verification (AWAI-4447 / ADR-0018).
 *
 * <p>Pure JDK 8 with zero external or Android dependencies so it runs identically inside Android
 * WebView 157 APKs and plain JVM regression suites. Key insertion order is preserved via
 * {@link LinkedHashMap} so removing {@code snapshotSha256} and re-serializing reproduces the exact
 * canonical payload hashed by {@code cloud-itonami/itonami}.
 */
public final class KikenSaitoJson {
    private static final int MAX_DEPTH = 64;

    private final String src;
    private int pos;

    private KikenSaitoJson(String src) {
        this.src = src;
        this.pos = 0;
    }

    public static Object parse(String json) {
        if (json == null) {
            throw new IllegalArgumentException("JSON input is null");
        }
        KikenSaitoJson parser = new KikenSaitoJson(json);
        parser.skipWhitespace();
        Object value = parser.parseValue(0);
        parser.skipWhitespace();
        if (parser.pos != parser.src.length()) {
            throw new IllegalArgumentException("Trailing characters after JSON root at offset " + parser.pos);
        }
        return value;
    }

    @SuppressWarnings("unchecked")
    public static Map<String, Object> parseObject(String json) {
        Object value = parse(json);
        if (!(value instanceof Map)) {
            throw new IllegalArgumentException("Expected JSON object at root");
        }
        return (Map<String, Object>) value;
    }

    /**
     * Emits compact JSON matching JavaScript {@code JSON.stringify} byte-for-byte.
     */
    public static String stringify(Object value) {
        StringBuilder sb = new StringBuilder(256);
        writeValue(value, sb);
        return sb.toString();
    }

    public static String sha256Hex(String utf8) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(utf8.getBytes(StandardCharsets.UTF_8));
            StringBuilder out = new StringBuilder(64);
            for (int i = 0; i < digest.length; i++) {
                out.append(String.format(Locale.ROOT, "%02x", digest[i] & 0xff));
            }
            return out.toString();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    public static String sha256Prefix64(String utf8) {
        return sha256Hex(utf8).substring(0, 16);
    }

    private Object parseValue(int depth) {
        if (depth > MAX_DEPTH) {
            throw new IllegalArgumentException("JSON nesting depth exceeds limit");
        }
        skipWhitespace();
        if (pos >= src.length()) {
            throw new IllegalArgumentException("Unexpected end of JSON input");
        }
        char c = src.charAt(pos);
        if (c == '{') return parseObj(depth + 1);
        if (c == '[') return parseArr(depth + 1);
        if (c == '"') return parseString();
        if (c == 't') return parseLiteral("true", Boolean.TRUE);
        if (c == 'f') return parseLiteral("false", Boolean.FALSE);
        if (c == 'n') return parseLiteral("null", null);
        if (c == '-' || (c >= '0' && c <= '9')) return parseNumber();
        throw new IllegalArgumentException("Unexpected character '" + c + "' at offset " + pos);
    }

    private Map<String, Object> parseObj(int depth) {
        expect('{');
        Map<String, Object> map = new LinkedHashMap<String, Object>();
        skipWhitespace();
        if (peek('}')) {
            pos++;
            return map;
        }
        while (true) {
            skipWhitespace();
            if (pos >= src.length() || src.charAt(pos) != '"') {
                throw new IllegalArgumentException("Expected object key string at offset " + pos);
            }
            String key = parseString();
            if (map.containsKey(key)) {
                throw new IllegalArgumentException("Duplicate JSON object key: " + key);
            }
            skipWhitespace();
            expect(':');
            Object val = parseValue(depth);
            map.put(key, val);
            skipWhitespace();
            if (peek(',')) {
                pos++;
            } else if (peek('}')) {
                pos++;
                return map;
            } else {
                throw new IllegalArgumentException("Expected ',' or '}' in object at offset " + pos);
            }
        }
    }

    private List<Object> parseArr(int depth) {
        expect('[');
        List<Object> list = new ArrayList<Object>();
        skipWhitespace();
        if (peek(']')) {
            pos++;
            return list;
        }
        while (true) {
            list.add(parseValue(depth));
            skipWhitespace();
            if (peek(',')) {
                pos++;
            } else if (peek(']')) {
                pos++;
                return list;
            } else {
                throw new IllegalArgumentException("Expected ',' or ']' in array at offset " + pos);
            }
        }
    }

    private String parseString() {
        expect('"');
        StringBuilder sb = new StringBuilder();
        while (pos < src.length()) {
            char c = src.charAt(pos++);
            if (c == '"') {
                return sb.toString();
            }
            if (c < 0x20) {
                throw new IllegalArgumentException("Unescaped control character in JSON string");
            }
            if (c == '\\') {
                if (pos >= src.length()) {
                    throw new IllegalArgumentException("Unterminated escape in JSON string");
                }
                char esc = src.charAt(pos++);
                switch (esc) {
                    case '"': sb.append('"'); break;
                    case '\\': sb.append('\\'); break;
                    case '/': sb.append('/'); break;
                    case 'b': sb.append('\b'); break;
                    case 'f': sb.append('\f'); break;
                    case 'n': sb.append('\n'); break;
                    case 'r': sb.append('\r'); break;
                    case 't': sb.append('\t'); break;
                    case 'u':
                        if (pos + 4 > src.length()) {
                            throw new IllegalArgumentException("Truncated \\u escape in JSON string");
                        }
                        int code = Integer.parseInt(src.substring(pos, pos + 4), 16);
                        pos += 4;
                        sb.append((char) code);
                        break;
                    default:
                        throw new IllegalArgumentException("Invalid JSON escape \\" + esc);
                }
            } else {
                sb.append(c);
            }
        }
        throw new IllegalArgumentException("Unterminated JSON string");
    }

    private Object parseLiteral(String expected, Object value) {
        if (!src.startsWith(expected, pos)) {
            throw new IllegalArgumentException("Invalid JSON literal at offset " + pos);
        }
        pos += expected.length();
        return value;
    }

    private Number parseNumber() {
        int start = pos;
        if (peek('-')) pos++;
        if (pos >= src.length()) {
            throw new IllegalArgumentException("Truncated JSON number");
        }
        if (src.charAt(pos) == '0') {
            pos++;
        } else if (src.charAt(pos) >= '1' && src.charAt(pos) <= '9') {
            while (pos < src.length() && src.charAt(pos) >= '0' && src.charAt(pos) <= '9') {
                pos++;
            }
        } else {
            throw new IllegalArgumentException("Invalid JSON number at offset " + pos);
        }
        boolean isFloat = false;
        if (peek('.')) {
            isFloat = true;
            pos++;
            int fracStart = pos;
            while (pos < src.length() && src.charAt(pos) >= '0' && src.charAt(pos) <= '9') {
                pos++;
            }
            if (pos == fracStart) {
                throw new IllegalArgumentException("Invalid JSON fraction at offset " + pos);
            }
        }
        if (peek('e') || peek('E')) {
            isFloat = true;
            pos++;
            if (peek('+') || peek('-')) pos++;
            int expStart = pos;
            while (pos < src.length() && src.charAt(pos) >= '0' && src.charAt(pos) <= '9') {
                pos++;
            }
            if (pos == expStart) {
                throw new IllegalArgumentException("Invalid JSON exponent at offset " + pos);
            }
        }
        String raw = src.substring(start, pos);
        if (!isFloat) {
            try {
                return Long.valueOf(Long.parseLong(raw));
            } catch (NumberFormatException overflow) {
                return Double.valueOf(Double.parseDouble(raw));
            }
        }
        return Double.valueOf(Double.parseDouble(raw));
    }

    private void skipWhitespace() {
        while (pos < src.length()) {
            char c = src.charAt(pos);
            if (c == ' ' || c == '\t' || c == '\n' || c == '\r') {
                pos++;
            } else {
                break;
            }
        }
    }

    private boolean peek(char expected) {
        return pos < src.length() && src.charAt(pos) == expected;
    }

    private void expect(char expected) {
        if (pos >= src.length() || src.charAt(pos) != expected) {
            throw new IllegalArgumentException("Expected '" + expected + "' at offset " + pos);
        }
        pos++;
    }

    @SuppressWarnings("unchecked")
    private static void writeValue(Object value, StringBuilder sb) {
        if (value == null) {
            sb.append("null");
        } else if (value instanceof String) {
            writeString((String) value, sb);
        } else if (value instanceof Boolean) {
            sb.append(((Boolean) value).booleanValue() ? "true" : "false");
        } else if (value instanceof Long || value instanceof Integer) {
            sb.append(value.toString());
        } else if (value instanceof Number) {
            double d = ((Number) value).doubleValue();
            if (Double.isNaN(d) || Double.isInfinite(d)) {
                sb.append("null");
            } else if (d == Math.rint(d) && d >= Long.MIN_VALUE && d <= Long.MAX_VALUE) {
                sb.append(Long.toString((long) d));
            } else {
                sb.append(Double.toString(d));
            }
        } else if (value instanceof Map) {
            sb.append('{');
            boolean first = true;
            for (Map.Entry<String, Object> entry : ((Map<String, Object>) value).entrySet()) {
                if (!first) sb.append(',');
                first = false;
                writeString(entry.getKey(), sb);
                sb.append(':');
                writeValue(entry.getValue(), sb);
            }
            sb.append('}');
        } else if (value instanceof List) {
            sb.append('[');
            List<Object> list = (List<Object>) value;
            for (int i = 0; i < list.size(); i++) {
                if (i > 0) sb.append(',');
                writeValue(list.get(i), sb);
            }
            sb.append(']');
        } else {
            throw new IllegalArgumentException("Unsupported JSON value type: " + value.getClass().getName());
        }
    }

    private static void writeString(String s, StringBuilder sb) {
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\b': sb.append("\\b"); break;
                case '\f': sb.append("\\f"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
                    } else if (Character.isHighSurrogate(c)) {
                        if (i + 1 < s.length() && Character.isLowSurrogate(s.charAt(i + 1))) {
                            sb.append(c).append(s.charAt(++i));
                        } else {
                            sb.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
                        }
                    } else if (Character.isLowSurrogate(c)) {
                        sb.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                    break;
            }
        }
        sb.append('"');
    }
}
