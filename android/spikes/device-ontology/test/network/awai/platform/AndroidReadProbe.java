package network.awai.platform;

import android.app.Instrumentation;
import android.content.Intent;
import android.os.Bundle;
import android.os.Process;
import android.os.UserHandle;

import network.awai.home.HomeActivity;
import org.kotoba.deviceapp.v01.DeviceAppClient.*;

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
            AndroidInstalledAppRead.OntologyRead read = read(home, current, InstalledAppRead.TARGET);
            InstalledAppRead.Result available = read.packageRead;
            if (!available.status.name().equals(expectedPackageResult)) {
                throw new AssertionError("expected " + expectedPackageResult + ", got " + available.status);
            }
            if (available.status == InstalledAppRead.Status.FOUND
                    && (!InstalledAppRead.TARGET.equals(available.packageId)
                        || !Long.valueOf(42).equals(available.versionCode))) {
                throw new AssertionError("unexpected synthetic package result");
            }
            if (available.status == InstalledAppRead.Status.FOUND) {
                if (!(read.ontology instanceof Success success) || !success.apps().isEmpty()) {
                    throw new AssertionError("SDK did not return a scoped success");
                }
                AndroidInstalledAppRead.OntologyRead invalid = AndroidInstalledAppRead.readOntology(
                    home, current, InstalledAppRead.TARGET, new DeviceId("example.invalid:fixture-device"),
                    new ScopeId("personal"), new SnapshotBasis("unknown-version-fixture", "{}", "{}"));
                if (!(invalid.ontology instanceof Refusal refusal) || refusal.error() != QueryError.UNKNOWN_VERSION) {
                    throw new AssertionError("SDK did not decode UNKNOWN_VERSION");
                }
                result.putString("ontology", "generated SDK parsed wire fixture; target filter returned zero rows");
                result.putString("ontologyRefusal", "UNKNOWN_VERSION");
            } else if (read.ontology != null) {
                throw new AssertionError("ontology result on absent target");
            }
            result.putString("packageResult", available.status.name());
            result.putString("negativeChecks", "PROFILE_DENIED TARGET_DENIED");
            finish(-1, result);
        } catch (TransportError | RuntimeException | AssertionError failure) {
            result.putString("failure", failure.toString());
            finish(1, result);
        }
    }

    private static AndroidInstalledAppRead.OntologyRead read(HomeActivity home, UserHandle profile, String target)
            throws TransportError {
        return AndroidInstalledAppRead.readOntology(home, profile, target,
            new DeviceId("example.invalid:fixture-device"), new ScopeId("personal"),
            new SnapshotBasis("synthetic-root", "{}", "{}"));
    }

    private static void check(HomeActivity home, UserHandle profile, String target, InstalledAppRead.Status expected)
            throws TransportError {
        AndroidInstalledAppRead.OntologyRead read = read(home, profile, target);
        InstalledAppRead.Result result = read.packageRead;
        if (result.status != expected || result.packageId != null || result.versionCode != null || read.ontology != null) {
            throw new AssertionError("expected " + expected + ", got " + result.status);
        }
    }
}
