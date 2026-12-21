// SPDX-License-Identifier: Apache-2.0
// AWAI-4296: run against a checkout patched by updater-feed.py configure-release:
//   javac -d out <Updater>/app/src/main/java/org/lineageos/updater/misc/DirectBootPolicy.java \
//     updater-checks/DirectBootPolicyCheck.java && java -cp out org.lineageos.updater.misc.DirectBootPolicyCheck
package org.lineageos.updater.misc;

/** Plain-JVM check for Direct Boot WorkManager guard and per-boot deduplication rules. */
public final class DirectBootPolicyCheck {
    private static int failures;

    private static void check(String name, boolean ok) {
        System.out.println((ok ? "PASS " : "FAIL ") + name);
        if (!ok) failures++;
    }

    public static void main(String[] args) {
        check("LOCKED_BOOT_COMPLETED is a boot report action",
                DirectBootPolicy.isBootReportAction(DirectBootPolicy.ACTION_LOCKED_BOOT_COMPLETED));
        check("BOOT_COMPLETED is a boot report action",
                DirectBootPolicy.isBootReportAction(DirectBootPolicy.ACTION_BOOT_COMPLETED));
        check("unrelated action is not a boot report action",
                !DirectBootPolicy.isBootReportAction("android.intent.action.USER_UNLOCKED"));
        check("null action is not a boot report action",
                !DirectBootPolicy.isBootReportAction(null));

        check("WorkManager initializes only when unlocked and not DE context",
                DirectBootPolicy.canInitializeWorkManager(true, false));
        check("WorkManager refused while locked on CE context",
                !DirectBootPolicy.canInitializeWorkManager(false, false));
        check("WorkManager refused on DE context even when unlocked",
                !DirectBootPolicy.canInitializeWorkManager(true, true));
        check("WorkManager refused while locked on DE context",
                !DirectBootPolicy.canInitializeWorkManager(false, true));

        check("runs unlocked boot handling once per boot count",
                DirectBootPolicy.shouldHandleUnlockedBoot(
                        DirectBootPolicy.ACTION_BOOT_COMPLETED, true, false, 41, 40));
        check("deduplicates repeated BOOT_COMPLETED in same boot count",
                !DirectBootPolicy.shouldHandleUnlockedBoot(
                        DirectBootPolicy.ACTION_BOOT_COMPLETED, true, false, 41, 41));
        check("refuses LOCKED_BOOT_COMPLETED in UpdaterReceiver",
                !DirectBootPolicy.shouldHandleUnlockedBoot(
                        DirectBootPolicy.ACTION_LOCKED_BOOT_COMPLETED, true, false, 41, 40));
        check("refuses BOOT_COMPLETED while locked",
                !DirectBootPolicy.shouldHandleUnlockedBoot(
                        DirectBootPolicy.ACTION_BOOT_COMPLETED, false, false, 41, 40));
        check("refuses BOOT_COMPLETED on DE context",
                !DirectBootPolicy.shouldHandleUnlockedBoot(
                        DirectBootPolicy.ACTION_BOOT_COMPLETED, true, true, 41, 40));
        check("runs when boot count unavailable (-1)",
                DirectBootPolicy.shouldHandleUnlockedBoot(
                        DirectBootPolicy.ACTION_BOOT_COMPLETED, true, false, -1, -1));
        check("refuses unrelated action",
                !DirectBootPolicy.shouldHandleUnlockedBoot("other", true, false, 41, 40));

        System.out.println(failures == 0 ? "OK" : failures + " FAILED");
        System.exit(failures == 0 ? 0 : 1);
    }
}
