package network.awai.platform;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import javax.net.ssl.HttpsURLConnection;

/**
 * The on-device {@link KikenSaitoDeltaPuller.Fetcher} (AWAI-4497): a plain HTTPS GET to
 * {@code https://yataverse.com} only.
 *
 * <p>The origin guard runs before the connection is opened; redirects are not followed (a 3xx is a
 * failure); caches, cookies and credentials are not used; only HTTP 200 with a body no larger than
 * the caller's limit is returned. The request carries no device or user data: the URL is the
 * public pointer path or a public CID.
 */
public final class KikenSaitoHttpsFetcher implements KikenSaitoDeltaPuller.Fetcher {
    public static final int CONNECT_TIMEOUT_MS = 10_000;
    public static final int READ_TIMEOUT_MS = 30_000;

    @Override
    public byte[] get(String url, int maxBytes) throws IOException {
        KikenSaitoDeltaStore.requireAllowedPullOrigin(url);
        HttpsURLConnection conn = (HttpsURLConnection) new URL(url).openConnection();
        try {
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
            conn.setReadTimeout(READ_TIMEOUT_MS);
            conn.setUseCaches(false);
            conn.setDoInput(true);
            conn.setRequestProperty("accept", "application/json, application/vnd.ipld.raw");
            int status = conn.getResponseCode();
            if (status != 200) {
                throw new IOException("HTTP " + status);
            }
            // The connection may not have moved to another host (no redirects, but check anyway).
            KikenSaitoDeltaStore.requireAllowedPullOrigin(conn.getURL().toString());
            long declared = conn.getContentLengthLong();
            if (declared > maxBytes) {
                throw new IOException("Response exceeds " + maxBytes + " bytes");
            }
            InputStream in = conn.getInputStream();
            try {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) != -1) {
                    if (out.size() + n > maxBytes) {
                        throw new IOException("Response exceeds " + maxBytes + " bytes");
                    }
                    out.write(buf, 0, n);
                }
                return out.toByteArray();
            } finally {
                in.close();
            }
        } finally {
            conn.disconnect();
        }
    }
}
