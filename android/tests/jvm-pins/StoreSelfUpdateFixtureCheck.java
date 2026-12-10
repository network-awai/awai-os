package network.awai.platform;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import org.json.JSONArray;
import org.json.JSONObject;

/** Runs against each pinned implementation and a real JVM org.json dependency. */
public final class StoreSelfUpdateFixtureCheck {
    private static final String ITEM = "network.itonami.qastorefixture";

    private interface Attempt {
        void run() throws Exception;
    }

    private static void expectRefusal(String reason, Attempt attempt) throws Exception {
        try {
            attempt.run();
        } catch (SecurityException failure) {
            if (reason.equals(failure.getMessage())) return;
            throw failure;
        }
        throw new AssertionError("expected refusal: " + reason);
    }

    private static byte[] read(Path directory, String name) throws Exception {
        return Files.readAllBytes(directory.resolve(name));
    }

    public static void main(String[] args) throws Exception {
        if (args.length != 5) {
            throw new IllegalArgumentException("trust-dir catalog-dir empty-catalog-dir now version");
        }
        Path trust = Paths.get(args[0]);
        Path signed = Paths.get(args[1]);
        Path empty = Paths.get(args[2]);
        long now = Long.parseLong(args[3]);
        int version = Integer.parseInt(args[4]);
        KeyList keys = KeyList.verify(read(trust, "keys.txt"), read(trust, "keys.sig"),
                read(trust, "store-root.der"), now, 1);
        JSONObject catalog = Catalog.verifyMetadata(read(signed, "catalog.json"),
                read(signed, "catalog.sig"), keys, now);
        JSONArray apps = catalog.getJSONArray("apps");
        if (catalog.getLong("revision") != version || apps.length() != 1) {
            throw new AssertionError("unexpected revision or fixture item count");
        }
        JSONObject item = apps.getJSONObject(0);
        if (!ITEM.equals(item.getString("id")) || item.getJSONArray("artifacts").length() != 0
                || item.length() != 5) {
            throw new AssertionError("fixture item carries unexpected metadata or delivery");
        }
        expectRefusal("catalog-app", () -> Catalog.verifyMetadata(read(empty, "catalog.json"),
                read(empty, "catalog.sig"), keys, now));

        // Exercise the exact selector used by Catalog.artifact before any APK can be opened.
        Method selector = Catalog.class.getDeclaredMethod("androidArtifact", String.class, JSONObject.class);
        selector.setAccessible(true);
        expectRefusal("no-android-artifact", () -> {
            try {
                selector.invoke(null, ITEM, item);
            } catch (InvocationTargetException failure) {
                if (failure.getCause() instanceof SecurityException) {
                    throw (SecurityException) failure.getCause();
                }
                throw failure;
            }
        });
        System.out.println("PASS: real KeyList and Catalog; empty catalog and Android delivery refused");
    }
}
