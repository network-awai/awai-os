package network.awai.platform;

import android.content.pm.PackageManager;
import android.os.Process;
import android.os.UserHandle;

import java.nio.file.Paths;
import java.util.ArrayList;
import org.kotoba.deviceapp.v01.DeviceAppClient;
import org.kotoba.deviceapp.v01.DeviceAppClient.*;

/** Native-only prototype entry. Compile separately from the shipped APK sources. */
final class AndroidInstalledAppRead {
    static final class OntologyRead {
        final InstalledAppRead.Result packageRead;
        final Result ontology;

        OntologyRead(InstalledAppRead.Result packageRead, Result ontology) {
            this.packageRead = packageRead;
            this.ontology = ontology;
        }
    }

    static OntologyRead readOntology(HostActivity caller, UserHandle requestedProfile, String target,
            DeviceId device, ScopeId scope, SnapshotBasis basis) throws TransportError {
        InstalledAppRead.Result packageRead = read(caller, requestedProfile, target);
        if (packageRead.status != InstalledAppRead.Status.FOUND) return new OntologyRead(packageRead, null);

        // The bundled backend and synthetic basis are supplied by the native host, never a WebView.
        DeviceAppClient sdk = new DeviceAppClient(Paths.get(
            caller.getApplicationInfo().nativeLibraryDir, "libdevice_app_ontology.so"));
        Result result = sdk.installedApps(device, scope, basis);
        if (result instanceof Success success) {
            var matching = new ArrayList<InstalledApp>();
            for (InstalledApp app : success.apps()) {
                if (target.equals(app.appId())) matching.add(app);
            }
            result = new Success(matching);
        }
        return new OntologyRead(packageRead, result);
    }

    static InstalledAppRead.Result read(HostActivity caller, UserHandle requestedProfile, String target) {
        // HostActivity comes from the in-process caller, and its mode is set by the
        // concrete Activity. A request cannot assert a caller mode or select another context.
        String hostMode = "network.awai.home".equals(caller.getPackageName()) ? caller.mode() : null;
        return InstalledAppRead.read(hostMode, Process.myUserHandle().equals(requestedProfile),
            target, packageId -> {
                try {
                    return caller.getPackageManager().getPackageInfo(packageId, 0).getLongVersionCode();
                } catch (PackageManager.NameNotFoundException absent) {
                    // The APK manifest explicitly makes this target visible in Home.
                    return null;
                }
            });
    }

    private AndroidInstalledAppRead() {}
}
