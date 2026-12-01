package network.awai.platform;

import android.app.Instrumentation;
import android.content.Intent;
import android.os.Bundle;
import android.os.Process;
import android.os.UserHandle;

import network.awai.home.HomeActivity;

/** Runs against a synthetic Home APK on a disposable Android emulator. */
public final class AndroidReadProbe extends Instrumentation {
    private String expectedPackageResult;

    @Override public void onCreate(Bundle arguments) {
        super.onCreate(arguments);
        expectedPackageResult = arguments.getString("expectedPackageResult");
        start();
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        try {
            HomeActivity home = (HomeActivity) startActivitySync(
                new Intent(getTargetContext(), HomeActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            UserHandle current = Process.myUserHandle();
            UserHandle other = UserHandle.getUserHandleForUid(98700000);
            check(home, other, InstalledAppRead.TARGET, InstalledAppRead.Status.PROFILE_DENIED);
            check(home, current, "invalid.example.notes", InstalledAppRead.Status.TARGET_DENIED);
            InstalledAppRead.Result available = AndroidInstalledAppRead.read(home, current, InstalledAppRead.TARGET);
            if (!available.status.name().equals(expectedPackageResult)) {
                throw new AssertionError("expected " + expectedPackageResult + ", got " + available.status);
            }
            if (available.status == InstalledAppRead.Status.FOUND
                    && (!InstalledAppRead.TARGET.equals(available.packageId)
                        || !Long.valueOf(42).equals(available.versionCode))) {
                throw new AssertionError("unexpected synthetic package result");
            }
            result.putString("packageResult", available.status.name());
            result.putString("negativeChecks", "PROFILE_DENIED TARGET_DENIED");
            finish(-1, result);
        } catch (RuntimeException | AssertionError failure) {
            result.putString("failure", failure.toString());
            finish(1, result);
        }
    }

    private static void check(HomeActivity home, UserHandle profile, String target, InstalledAppRead.Status expected) {
        InstalledAppRead.Result result = AndroidInstalledAppRead.read(home, profile, target);
        if (result.status != expected || result.packageId != null || result.versionCode != null) {
            throw new AssertionError("expected " + expected + ", got " + result.status);
        }
    }
}
