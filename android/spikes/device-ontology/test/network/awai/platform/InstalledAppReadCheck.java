package network.awai.platform;

import static network.awai.platform.InstalledAppRead.Status.*;

public final class InstalledAppReadCheck {
    private static void check(String name, InstalledAppRead.Status expected, String mode,
            boolean currentProfile, String target, InstalledAppRead.PackageLookup lookup, int expectedReads) {
        int[] reads = {0};
        InstalledAppRead.Result result = InstalledAppRead.read(mode, currentProfile, target, id -> {
            reads[0]++;
            if (!InstalledAppRead.TARGET.equals(id)) throw new AssertionError("unexpected target");
            return lookup.versionCode(id);
        });
        if (result.status != expected || reads[0] != expectedReads) {
            throw new AssertionError(name + ": " + result.status + ", package reads=" + reads[0]);
        }
        if (expected == FOUND) {
            if (!target.equals(result.packageId) || !Long.valueOf(4294967303L).equals(result.versionCode)) {
                throw new AssertionError(name + ": changed package ID or 64-bit version");
            }
        } else if (result.packageId != null || result.versionCode != null) {
            throw new AssertionError(name + ": package metadata leaked");
        }
        System.out.println(name + " " + result.status + " package_reads=" + reads[0]);
    }

    public static void main(String[] args) {
        String target = InstalledAppRead.TARGET;
        InstalledAppRead.PackageLookup present = id -> 4294967303L;
        check("allowed", FOUND, "home", true, target, present, 1);
        check("caller", CALLER_DENIED, "store", true, target, present, 0);
        check("profile", PROFILE_DENIED, "home", false, target, present, 0);
        check("target", TARGET_DENIED, "home", true, "synthetic.other.app", present, 0);
        check("missing-target", TARGET_DENIED, "home", true, null, present, 0);
        check("absent", ABSENT, "home", true, target, id -> null, 1);
        check("os-permission", CALLER_DENIED, "home", true, target, id -> {
            throw new SecurityException();
        }, 1);
        check("os-unknown", INDETERMINATE, "home", true, target, id -> {
            throw new IllegalStateException();
        }, 1);
    }
}
