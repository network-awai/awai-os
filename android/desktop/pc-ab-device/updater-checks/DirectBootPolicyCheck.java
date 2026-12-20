// SPDX-License-Identifier: Apache-2.0
// AWAI-4296: run against a checkout patched by updater-feed.py configure-release:
//   javac -d out <Updater>/app/src/main/java/org/lineageos/updater/misc/DirectBootPolicy.java \
//     updater-checks/DirectBootPolicyCheck.java && java -cp out org.lineageos.updater.misc.DirectBootPolicyCheck
package org.lineageos.updater.misc;

/** Plain-JVM check for Direct Boot DE-storage migration and per-boot deduplication rules. */
public final class DirectBootPolicyCheck {
    private static int failures;

    private static void check(String name, boolean ok) {
        System.out.println((ok ? "PASS " : "FAIL ") + name);
        if (!ok) failures++;
    }

    public static void main(String[] args) {
        check("LOCKED_BOOT_COMPLETED is a boot action",
                DirectBootPolicy.isBootAction(DirectBootPolicy.ACTION_LOCKED_BOOT_COMPLETED));
        check("BOOT_COMPLETED is a boot action",
                DirectBootPolicy.isBootAction(DirectBootPolicy.ACTION_BOOT_COMPLETED));
        check("unrelated action is not a boot action",
                !DirectBootPolicy.isBootAction("android.intent.action.USER_UNLOCKED"));
        check("null action is not a boot action",
                !DirectBootPolicy.isBootAction(null));

        check("migrates once user unlocked, not yet migrated, and DE context",
                DirectBootPolicy.shouldMigrateCeToDe(true, false, true));
        check("does not migrate before unlock",
                !DirectBootPolicy.shouldMigrateCeToDe(false, false, true));
        check("does not migrate twice",
                !DirectBootPolicy.shouldMigrateCeToDe(true, true, true));
        check("does not migrate without DE context",
                !DirectBootPolicy.shouldMigrateCeToDe(true, false, false));

        check("copies DataStore when CE exists and DE does not",
                DirectBootPolicy.shouldCopyDataStoreFile(true, false));
        check("does not overwrite existing DE DataStore",
                !DirectBootPolicy.shouldCopyDataStoreFile(true, true));
        check("skips missing CE DataStore",
                !DirectBootPolicy.shouldCopyDataStoreFile(false, false));
        check("skips when neither exists",
                !DirectBootPolicy.shouldCopyDataStoreFile(false, true));

        check("runs on first locked boot",
                DirectBootPolicy.shouldRunBootHandling(
                        DirectBootPolicy.ACTION_LOCKED_BOOT_COMPLETED, 41, 40, false));
        check("deduplicates unlocked boot in same boot count when nothing migrated",
                !DirectBootPolicy.shouldRunBootHandling(
                        DirectBootPolicy.ACTION_BOOT_COMPLETED, 41, 41, false));
        check("reruns unlocked boot right after CE->DE migration on upgrade",
                DirectBootPolicy.shouldRunBootHandling(
                        DirectBootPolicy.ACTION_BOOT_COMPLETED, 41, 41, true));
        check("runs when boot count unavailable (-1)",
                DirectBootPolicy.shouldRunBootHandling(
                        DirectBootPolicy.ACTION_LOCKED_BOOT_COMPLETED, -1, -1, false));
        check("refuses unrelated action even when migrated",
                !DirectBootPolicy.shouldRunBootHandling("other", 41, 40, true));

        System.out.println(failures == 0 ? "OK" : failures + " FAILED");
        System.exit(failures == 0 ? 0 : 1);
    }
}
