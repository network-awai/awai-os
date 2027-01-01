package network.awai.hataraku.core;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/**
 * As much of HTTP/1.1 as the two ends of this app need: read one message, write one message, close. Everything has a size
 * limit, a message with two lengths is refused, and header names are lower case.
 */
public final class Http {
    private Http() {}
    static final int MAX_HEAD = 16 * 1024;

    /** `first` is the request line or the status line. The body is still unread; {@link #body} reads it. */
    public record Head(String first, Map<String, String> headers) {
        public String method() { return part(0); }
        public String path() { return part(1); }
        public int status() { try { return Integer.parseInt(part(1)); } catch (NumberFormatException e) { return 0; } }
        private String part(int i) { String[] p = first.split(" ", 3); return i < p.length ? p[i] : ""; }
        public String header(String name) { return headers.get(name); }
    }
    public static final class Refused extends IOException {
        public final int status;
        public Refused(int status, String why) { super(why); this.status = status; }
    }

    private static String line(InputStream in, int[] left) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        for (int c; (c = in.read()) != '\n'; ) {
            if (c < 0) { if (b.size() == 0) return null; throw new EOFException(); }
            if (--left[0] < 0) throw new Refused(431, "head-too-large");
            b.write(c);
        }
        String s = b.toString("ISO-8859-1");
        return s.endsWith("\r") ? s.substring(0, s.length() - 1) : s;
    }
    /** Null when the other side closed without sending anything. */
    public static Head head(InputStream in) throws IOException {
        int[] left = {MAX_HEAD};
        String first = line(in, left);
        if (first == null) return null;
        Map<String, String> h = new LinkedHashMap<>();
        for (String l; ; ) {
            l = line(in, left);
            if (l == null) throw new EOFException();
            if (l.isEmpty()) return new Head(first, h);
            int c = l.indexOf(':');
            if (c < 1 || !l.substring(0, c).matches("[A-Za-z0-9_!#$%&'*+.^`|~-]+")) throw new Refused(400, "bad-header");
            String k = l.substring(0, c).toLowerCase(Locale.ROOT), v = l.substring(c + 1).trim();
            if (h.put(k, v) != null && (k.equals("content-length") || k.equals("host") || k.equals("transfer-encoding") || k.equals("authorization") || k.equals("origin"))) throw new Refused(400, "repeated-header");
        }
    }
    public static byte[] body(InputStream in, Head h, int max) throws IOException {
        String coding = h.header("transfer-encoding"), length = h.header("content-length");
        if (coding != null) {
            if (!coding.equalsIgnoreCase("chunked") || length != null) throw new Refused(400, "bad-length");
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            while (true) {
                String l = line(in, new int[] {256});
                if (l == null || !l.split(";", 2)[0].trim().matches("[0-9a-fA-F]{1,7}")) throw new Refused(400, "bad-chunk");
                int n = Integer.parseInt(l.split(";", 2)[0].trim(), 16);
                if (b.size() + n > max) throw new Refused(413, "body-too-large");
                if (n == 0) { for (int[] left = {1024}; ; ) { l = line(in, left); if (l == null || l.isEmpty()) return b.toByteArray(); } }
                b.write(exactly(in, n));
                if (!"".equals(line(in, new int[] {2}))) throw new Refused(400, "bad-chunk");
            }
        }
        if (length == null) return new byte[0];
        if (!length.matches("[0-9]{1,9}")) throw new Refused(400, "bad-length");
        int n = Integer.parseInt(length);
        if (n > max) throw new Refused(413, "body-too-large");
        return exactly(in, n);
    }
    private static byte[] exactly(InputStream in, int n) throws IOException {
        byte[] b = in.readNBytes(n);
        if (b.length != n) throw new EOFException();
        return b;
    }
    public static void request(OutputStream out, String method, String path, byte[] body) throws IOException {
        out.write(Crypto.utf8(method + " " + path + " HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: " + body.length + "\r\n\r\n"));
        out.write(body);
        out.flush();
    }
    public static void answer(OutputStream out, int status, String json) throws IOException {
        byte[] b = Crypto.utf8(json);
        String extra = status == 401 ? "WWW-Authenticate: Bearer\r\n" : "";
        out.write(Crypto.utf8("HTTP/1.1 " + status + " " + (status < 400 ? "OK" : "Refused") + "\r\nContent-Type: application/json; charset=utf-8\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n" + extra + "Content-Length: " + b.length + "\r\n\r\n"));
        out.write(b);
        out.flush();
    }
}
