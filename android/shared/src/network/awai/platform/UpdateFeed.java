package network.awai.platform;

import android.content.Context;

import java.nio.charset.StandardCharsets;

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

    private UpdateFeed(boolean development, String scope, String base) {
        this.development = development;
        this.scope = scope;
        this.base = base;
    }

    static UpdateFeed read(Context context) {
        try {
            byte[] root = Integrity.read(context.getAssets().open("store-root.der"), 4096);
            String hash = Integrity.sha256(root);
            if (DEVELOPMENT_ROOT.equals(hash)) return resolve(hash, null);
            if (!PRODUCT_ROOT.equals(hash)) return null;
            byte[] channel = Integrity.read(context.getAssets().open(PRODUCT_ASSET), 63);
            return resolve(hash, new String(channel, StandardCharsets.US_ASCII));
        } catch (Exception missingOrInvalidAsset) {
            return null;
        }
    }

    static UpdateFeed resolve(String root, String channel) {
        String latest = REPOSITORY + "main/store/latest/";
        if (DEVELOPMENT_ROOT.equals(root) && channel == null) return new UpdateFeed(true, "", latest);
        if (PRODUCT_ROOT.equals(root) && channel != null
                && channel.matches("[a-z0-9][a-z0-9-]{0,62}") && !channel.equals("dev")
                && !channel.equals("development")) {
            return new UpdateFeed(false, "." + root + "." + channel, latest + channel + "/");
        }
        return null;
    }
}
