package network.awai.platform;

/** Local prototype policy for the package-version read already used by Home. */
final class InstalledAppRead {
    static final String TARGET = "network.itonami.yotei";

    enum Status {
        FOUND, ABSENT, CALLER_DENIED, PROFILE_DENIED, TARGET_DENIED, INDETERMINATE
    }

    static final class Result {
        final Status status;
        final String packageId;
        final Long versionCode;

        private Result(Status status, String packageId, Long versionCode) {
            this.status = status;
            this.packageId = packageId;
            this.versionCode = versionCode;
        }

        static Result unavailable(Status status) {
            return new Result(status, null, null);
        }
    }

    interface PackageLookup {
        // null means the explicitly visible package is absent for this user.
        Long versionCode(String packageId) throws SecurityException;
    }

    static Result read(String hostMode, boolean currentProfile, String target, PackageLookup packages) {
        if (!"home".equals(hostMode)) return Result.unavailable(Status.CALLER_DENIED);
        if (!currentProfile) return Result.unavailable(Status.PROFILE_DENIED);
        if (!TARGET.equals(target)) return Result.unavailable(Status.TARGET_DENIED);
        try {
            Long versionCode = packages.versionCode(target);
            if (versionCode == null) return Result.unavailable(Status.ABSENT);
            return new Result(Status.FOUND, target, versionCode);
        } catch (SecurityException denied) {
            return Result.unavailable(Status.CALLER_DENIED);
        } catch (RuntimeException unavailable) {
            return Result.unavailable(Status.INDETERMINATE);
        }
    }

    private InstalledAppRead() {}
}
