package network.awai.store;

import android.app.AlertDialog;

import network.awai.installer.IAwaiUpdateInstaller;
import network.awai.platform.Catalog;
import network.awai.platform.Strings;

public final class StoreActivity extends network.awai.platform.HostActivity {
    private AlertDialog catalogConfirmation;

    @Override protected String mode() { return "store"; }

    @Override protected void onResume() {
        super.onResume();
        PendingBaselines.retry(getApplicationContext());
    }

    @Override protected String productRepositoryUrl(String id) {
        try {
            StoreFdroidUpdate update = StoreFdroidUpdate.read(this, id);
            return update == null ? "" : update.repositoryUrl();
        } catch (Exception invalid) {
            // Keep malformed product configuration out of the legacy download path.
            return Strings.get(this, "store_repo_config_invalid");
        }
    }

    @Override protected void confirmProductCatalogRefresh() {
        if (installing || catalogConfirmation != null || isFinishing() || isDestroyed()) return;
        try {
            StoreFdroidUpdate update = StoreFdroidUpdate.read(this, Catalog.STORE_PACKAGE);
            if (update == null) return;
            catalogConfirmation = new AlertDialog.Builder(this)
                    .setTitle(Strings.get(this, "store_catalog_refresh_title"))
                    .setMessage(Strings.get(this, "store_catalog_refresh_message", update.catalogUrl()))
                    .setNegativeButton(Strings.get(this, "store_cancel"), null)
                    .setPositiveButton(Strings.get(this, "store_download_and_verify"), (dialog, choice) -> refreshCatalog(update))
                    .create();
            catalogConfirmation.setOnDismissListener(dialog -> catalogConfirmation = null);
            catalogConfirmation.show();
        } catch (Exception invalid) {
            message(Strings.get(this, "store_repo_config_invalid"));
        }
    }

    private void refreshCatalog(StoreFdroidUpdate update) {
        if (installing) return;
        installing = true;
        new Thread(() -> {
            try {
                update.refreshCatalog(getApplicationContext());
                message(Strings.get(this, "store_catalog_refresh_ok"));
            } catch (Exception failure) {
                android.util.Log.w("AwaiStore", "Signed catalog refresh did not complete", failure);
                message(Strings.get(this, "store_catalog_refresh_failed"));
            } finally {
                installing = false;
            }
        }, "awai-fdroid-catalog").start();
    }

    @Override protected boolean confirmProductInstall(Catalog catalog, String id, boolean installed)
            throws Exception {
        StoreFdroidUpdate update = StoreFdroidUpdate.read(this, id);
        if (update == null) return false;
        if (!catalog.online) throw new SecurityException("online-catalog-required");
        long version = catalog.app(id).getLong("versionCode");
        String description = Strings.get(this, "store_app_download_message",
                catalog.app(id).getString("name"), version, update.disclosure(id, version));
        new AlertDialog.Builder(this)
                .setTitle(Strings.get(this, "store_app_download_title"))
                .setMessage(description)
                .setNegativeButton(Strings.get(this, "store_cancel"), null)
                .setPositiveButton(Strings.get(this, "store_download_and_verify"), (dialog, choice) -> installProduct(update, catalog, id, installed))
                .show();
        return true;
    }

    private void installProduct(StoreFdroidUpdate update, Catalog catalog, String id, boolean installed) {
        if (installing) return;
        installing = true;
        new Thread(() -> {
            try {
                int result = update.install(this, catalog, id, installed, (apk, entry, index, raw, signature) -> {
                    // Keep only signed metadata. The OS obtains and verifies the APK
                    // from PackageManager after the ordinary install completes.
                    if (!getPackageName().equals(id)) {
                        try {
                            long expiry = new org.json.JSONObject(catalog.json()).getLong("expiresAt");
                            PendingBaselines.remember(this, id, catalog.app(id).getLong("versionCode"),
                                    expiry, entry, index, raw, signature);
                        } catch (Exception unavailable) {
                            android.util.Log.w("AwaiStore", "Could not retain the installer metadata", unavailable);
                        }
                    }
                    try {
                        commitConfirmedApk(catalog, id, apk);
                    } catch (Exception failure) {
                        PendingBaselines.discard(this, id);
                        throw failure;
                    }
                });
                if (result == IAwaiUpdateInstaller.UPDATED) message(Strings.get(this, "store_updated"));
                else if (result != IAwaiUpdateInstaller.REQUIRES_USER_ACTION) message(Strings.get(this, "store_update_refused_os"));
            } catch (Exception failure) {
                android.util.Log.w("AwaiStore", "Signed repository install did not complete", failure);
                message(Strings.get(this, "store_repo_install_failed"));
            } finally {
                installing = false;
            }
        }, "awai-fdroid-install").start();
    }
}
