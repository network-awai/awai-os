package network.awai.platform;

import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.util.Base64;
import org.json.JSONObject;

/** Runs the same signed pointer envelope entry point as the production updater. */
public final class ProductionPointerAssertions {
    private static final String REVISION = "0123456789abcdef0123456789abcdef01234567";
    private static final String DIST = "https://raw.githubusercontent.com/network-awai/awai-os/"
            + REVISION + "/store/distribution/";
    private static final String RELEASE = DIST + "rel-20261130-r17/";
    private static final String CATALOG = RELEASE + "catalog-envelope.json";
    private static final String APK = RELEASE + "packages/itonami.apk";
    private static final String APP = "network.itonami.app";
    private static final long NOW = 1796000000L;

    private ProductionPointerAssertions() {}

    public static int check() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("RSA");
        generator.initialize(2048);
        KeyPair root = generator.generateKeyPair();
        KeyPair catalog = generator.generateKeyPair();
        KeyPair pointer = generator.generateKeyPair();
        byte[] keyList = ("itonami.store.keys.v1\nsequence 1\nissued " + (NOW - 60)
                + "\nexpires " + (NOW + 3600) + "\nkey catalog " + base64(catalog.getPublic().getEncoded())
                + "\nkey pointer " + base64(pointer.getPublic().getEncoded()) + "\n")
                .getBytes(StandardCharsets.US_ASCII);
        KeyList keys = KeyList.verify(keyList, sign(keyList, root), root.getPublic().getEncoded(), NOW, 0);

        LatestPointer accepted = LatestPointer.verifyEnvelope(envelope(CATALOG, APK, pointer), keys, NOW, 1, true);
        require(CATALOG.equals(accepted.catalog.url), "production catalog URL preserved");
        require(APK.equals(accepted.apks.get(APP).url), "production APK URL preserved");
        require(LatestPointer.verifyEnvelope(envelope(DIST + "dev-r17/catalog-envelope.json",
                DIST + "dev-r17/itonami.apk", pointer), keys, NOW, 1).apks.containsKey(APP),
                "existing development envelope remains compatible");
        refuse(DIST + "dev-r17/catalog-envelope.json", APK, pointer, keys, "pointer-release-url");
        refuse(CATALOG, DIST + "dev-r17/itonami.apk", pointer, keys, "pointer-release-url");
        refuse(CATALOG, APK.replace("/network-awai/awai-os/", "/network-awai/other/"), pointer, keys, "pointer-url");
        refuse(CATALOG, RELEASE + "../itonami.apk", pointer, keys, "pointer-url");
        refuse(CATALOG, APK, catalog, keys, "pointer-signature");
        String limitedRepository = "https://store-qa.example.net/awai/releases/";
        String limitedCatalog = limitedRepository + CATALOG.substring(UpdateFeed.REPOSITORY.length());
        String limitedApk = limitedRepository + APK.substring(UpdateFeed.REPOSITORY.length());
        LatestPointer limited = LatestPointer.verifyEnvelope(envelope(limitedCatalog, limitedApk, pointer),
                keys, NOW, 1, true, limitedRepository);
        require(limitedApk.equals(limited.apks.get(APP).url), "limited signed APK URL preserved");
        refuse(limitedCatalog, limitedApk, pointer, keys, "pointer-url");
        refuse(limitedCatalog, APK, pointer, keys, "pointer-url", limitedRepository);
        refuse(limitedCatalog, limitedApk.replace(REVISION, "f" + REVISION.substring(1)),
                pointer, keys, "pointer-url", limitedRepository);
        String approvedSha = Integrity.sha256(new byte[]{1});
        require(APK.equals(AutoUpdater.approvedProductPin(accepted, APP, approvedSha).url),
                "interactive approval selects the current signed APK");
        refuseSelection(accepted, APP, Integrity.sha256(new byte[]{2}));
        refuseSelection(accepted, "network.awai.gaka", approvedSha);
        return 15;
    }

    private static void refuseSelection(LatestPointer pointer, String app, String sha) {
        try {
            AutoUpdater.approvedProductPin(pointer, app, sha);
        } catch (SecurityException refused) {
            require("product-selection-changed".equals(refused.getMessage()), "unexpected selection refusal");
            return;
        }
        throw new AssertionError("expected selection refusal");
    }

    private static void refuse(String catalog, String apk, KeyPair signer, KeyList keys, String reason)
            throws Exception {
        refuse(catalog, apk, signer, keys, reason, UpdateFeed.REPOSITORY);
    }

    private static void refuse(String catalog, String apk, KeyPair signer, KeyList keys,
                               String reason, String repository) throws Exception {
        try {
            LatestPointer.verifyEnvelope(envelope(catalog, apk, signer), keys, NOW, 1, true, repository);
        } catch (SecurityException refused) {
            require(reason.equals(refused.getMessage()), "expected " + reason + ", got " + refused.getMessage());
            return;
        }
        throw new AssertionError("expected rejection: " + reason);
    }

    private static byte[] envelope(String catalog, String apk, KeyPair key) throws Exception {
        String raw = new JSONObject().put("schema", LatestPointer.SCHEMA).put("sequence", 1)
                .put("issuedAt", NOW - 60).put("expiresAt", NOW + 3600)
                .put("pins", new JSONObject().put("revision", REVISION).put("catalog", pin(catalog))
                        .put("apks", new JSONObject().put(APP, pin(apk)))).toString();
        return new JSONObject().put("raw", raw).put("signature", base64(sign(raw.getBytes(StandardCharsets.UTF_8), key)))
                .toString().getBytes(StandardCharsets.UTF_8);
    }

    private static JSONObject pin(String url) throws Exception {
        return new JSONObject().put("url", url).put("sha256", Integrity.sha256(new byte[]{1})).put("maxBytes", 100);
    }

    private static byte[] sign(byte[] data, KeyPair pair) throws Exception {
        Signature signature = Signature.getInstance("SHA256withRSA");
        signature.initSign(pair.getPrivate());
        signature.update(data);
        return signature.sign();
    }

    private static String base64(byte[] data) {
        return Base64.getEncoder().encodeToString(data);
    }

    private static void require(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
}
