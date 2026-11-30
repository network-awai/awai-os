package network.awai.platform;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.AssetManager;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;

/**
 * Which keys this Store trusts for its catalog and its latest pointer (AWAI-3775).
 *
 * <p>The package bundles the root public key ({@code store-root.der}) and a root-signed key list
 * ({@code keys.txt}, {@code keys.sig}). A newer list fetched from {@link #URL} is kept in private
 * storage after it verifies against the same root. The host remembers the highest list sequence it has
 * accepted and refuses any list below it, bundled or fetched. Verification grants nothing: fetching the
 * list needs the same standing update approval as the pointer.
 *
 * <p>A package without a root or a list trusts nothing: every catalog and pointer is refused.
 */
public final class StoreTrust {
    public static final String URL =
            "https://raw.githubusercontent.com/network-awai/awai-os/main/store/latest/keys-envelope.json";
    public static final int MAX_ENVELOPE_BYTES = 32768;
    static final String PREFS = "store-keys";

    /** The list to use now. Records its sequence as the floor when it is higher than the saved one. */
    public static synchronized KeyList load(Context c) throws Exception {
        SharedPreferences p = c.getSharedPreferences(PREFS, 0);
        Lists lists = new Lists(c.getAssets(), p);
        requireSameSequence(lists.bundledSequence, lists.bundledRaw, lists.savedSequence, lists.savedRaw);
        KeyList k = KeyList.choose(lists.bundledRaw, lists.bundledSig, lists.savedRaw, lists.savedSig,
                lists.root, lists.now, lists.floor);
        if (k.sequence > p.getLong("highest", 0) && !p.edit().putLong("highest", k.sequence).commit())
            throw new SecurityException("keys-store");
        return k;
    }

    /**
     * Verifies a fetched list envelope against the root, rejecting older sequences and different bytes at
     * an existing sequence. A newer list can replace an expired or conflicting saved list.
     */
    public static synchronized KeyList admit(Context c, byte[] envelope) throws Exception {
        if (envelope == null || envelope.length > MAX_ENVELOPE_BYTES) throw new SecurityException("keys-size");
        JSONObject e = new JSONObject(new String(envelope, StandardCharsets.UTF_8));
        if (e.length() != 2) throw new SecurityException("keys-shape");
        byte[] raw = e.getString("raw").getBytes(StandardCharsets.US_ASCII);
        byte[] sig = java.util.Base64.getMimeDecoder().decode(e.getString("signature"));
        SharedPreferences p = c.getSharedPreferences(PREFS, 0);
        Lists lists = new Lists(c.getAssets(), p);
        KeyList fetched = KeyList.verify(raw, sig, lists.root, lists.now, lists.floor);
        requireSameSequence(fetched.sequence, raw, lists.bundledSequence, lists.bundledRaw);
        requireSameSequence(fetched.sequence, raw, lists.savedSequence, lists.savedRaw);
        if (fetched.sequence == lists.floor) {
            if (fetched.sequence != lists.bundledSequence && fetched.sequence != lists.savedSequence)
                throw new SecurityException("keys-sequence-conflict");
            return fetched;
        }
        if (!p.edit().putString("raw", encode(fetched.raw())).putString("signature", encode(fetched.signature()))
                .putLong("highest", fetched.sequence).commit()) throw new SecurityException("keys-store");
        return fetched;
    }

    private static final class Lists {
        final byte[] root, bundledRaw, bundledSig, savedRaw, savedSig;
        final long now, bundledSequence, savedSequence, floor;

        Lists(AssetManager assets, SharedPreferences prefs) throws Exception {
            root = Integrity.read(assets.open("store-root.der"), 4096);
            bundledRaw = Integrity.read(assets.open("keys.txt"), KeyList.MAX_BYTES);
            bundledSig = Integrity.read(assets.open("keys.sig"), 4096);
            savedRaw = decode(prefs.getString("raw", null));
            savedSig = decode(prefs.getString("signature", null));
            now = System.currentTimeMillis() / 1000;
            bundledSequence = KeyList.authenticatedSequence(bundledRaw, bundledSig, root, now);
            savedSequence = savedSequence();
            floor = Math.max(prefs.getLong("highest", 0), Math.max(bundledSequence, savedSequence));
        }

        private long savedSequence() throws Exception {
            if (savedRaw == null) return 0;
            try {
                return KeyList.authenticatedSequence(savedRaw, savedSig, root, now);
            } catch (SecurityException invalidSaved) {
                // Keep the persisted floor; unauthenticated bytes cannot establish a sequence identity.
                return 0;
            }
        }
    }

    private static void requireSameSequence(long sequence, byte[] raw, long existingSequence, byte[] existingRaw) {
        if (sequence == existingSequence && !java.util.Arrays.equals(raw, existingRaw))
            throw new SecurityException("keys-sequence-conflict");
    }

    private static byte[] decode(String s) { return s == null ? null : java.util.Base64.getDecoder().decode(s); }
    private static String encode(byte[] b) { return java.util.Base64.getEncoder().encodeToString(b); }

    private StoreTrust() { }
}
