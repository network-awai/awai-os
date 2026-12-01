package network.awai.platform;

import android.content.Context;

import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;

/** The update destination fixed in the installed Store APK. */
final class UpdateFeed {
    private static final String DEVELOPMENT_ROOT =
            "8707b4bbca6d14338f6ef29e816a2141594b7f9a9e70f338258b00682bec0e5b";
    private static final String PRODUCT_ROOT =
            "a67d9d2cdadf353524d8b16c8f36d666a8d4004772d835994d1031ee2e347d6f";
    static final String REPOSITORY = "https://raw.githubusercontent.com/network-awai/awai-os/";
    static final String PRODUCT_ASSET = "product-update-feed.txt";

    final boolean development;
    final String scope;
    final String base;
    final String repository;

    private UpdateFeed(boolean development, String scope, String repository, String channel) {
        this.development = development;
        this.scope = scope;
        this.repository = repository;
        this.base = repository + "main/store/latest/" + (channel == null ? "" : channel + "/");
    }

    static UpdateFeed read(Context context) {
        try {
            byte[] root = Integrity.read(context.getAssets().open("store-root.der"), 4096);
            String hash = Integrity.sha256(root);
            if (DEVELOPMENT_ROOT.equals(hash)) return resolve(hash, null);
            if (!PRODUCT_ROOT.equals(hash)) return null;
            byte[] configuration = Integrity.read(context.getAssets().open(PRODUCT_ASSET), 576);
            return resolve(hash, new String(configuration, StandardCharsets.US_ASCII));
        } catch (Exception missingOrInvalidAsset) {
            return null;
        }
    }

    static UpdateFeed resolve(String root, String configuration) {
        if (DEVELOPMENT_ROOT.equals(root) && configuration == null)
            return new UpdateFeed(true, "", REPOSITORY, null);
        if (!PRODUCT_ROOT.equals(root) || configuration == null) return null;

        String[] fields = configuration.split("\\n", -1);
        String channel = fields[0];
        if (fields.length > 2 || !channel.matches("[a-z0-9][a-z0-9-]{0,62}")
                || "dev".equals(channel) || "development".equals(channel)) return null;
        String repository = fields.length == 2 ? fields[1] : REPOSITORY;
        if (!validRepository(repository)) return null;
        String scope = "." + root + "." + channel;
        if (!REPOSITORY.equals(repository)) {
            try {
                scope += "." + Integrity.sha256(repository.getBytes(StandardCharsets.US_ASCII));
            } catch (GeneralSecurityException unavailable) {
                return null;
            }
        }
        return new UpdateFeed(false, scope, repository, channel);
    }

    private static boolean validRepository(String repository) {
        return repository.length() <= 512 && repository.matches(
                "https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+"
                + "[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?/(?:[A-Za-z0-9_-]+/)*");
    }

    boolean permitsFetch(String url) {
        if ((base + "keys-envelope.json").equals(url) || (base + "pointer-envelope.json").equals(url)) return true;
        int start = repository.length();
        if (url == null || !url.startsWith(repository) || url.length() <= start + 40) return false;
        String relative = distributionPath(url, repository, url.substring(start, start + 40));
        return relative != null && (development || isReleasePath(relative));
    }

    static String distributionPath(String url, String repository, String revision) {
        if (!revision.matches("[0-9a-f]{40}")) return null;
        String prefix = repository + revision + "/store/distribution/";
        if (!url.startsWith(prefix) || url.contains("%") || url.contains("\\")) return null;
        try {
            URI uri = new URI(url);
            if (!uri.normalize().equals(uri) || uri.getRawQuery() != null || uri.getRawFragment() != null)
                return null;
            return url.substring(prefix.length());
        } catch (java.net.URISyntaxException invalid) {
            return null;
        }
    }

    static boolean isReleasePath(String path) {
        return path.matches("rel-[0-9]{8}-r[0-9]+/[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*");
    }
}
