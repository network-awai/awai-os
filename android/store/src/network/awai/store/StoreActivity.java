package network.awai.store;

import android.app.AlertDialog;

import network.awai.installer.IAwaiUpdateInstaller;
import network.awai.platform.Catalog;

public final class StoreActivity extends network.awai.platform.HostActivity {
    @Override protected String mode() { return "store"; }

    @Override protected String productRepositoryUrl(String id) {
        try {
            StoreFdroidUpdate update = StoreFdroidUpdate.read(this, id);
            return update == null ? "" : update.repositoryUrl();
        } catch (Exception invalid) {
            // Keep malformed product configuration out of the legacy download path.
            return "署名付きリポジトリ設定を確認できません。";
        }
    }

    @Override protected boolean confirmProductInstall(Catalog catalog, String id, boolean installed)
            throws Exception {
        StoreFdroidUpdate update = StoreFdroidUpdate.read(this, id);
        if (update == null) return false;
        if (!catalog.online) throw new SecurityException("online-catalog-required");
        long version = catalog.app(id).getLong("versionCode");
        String description = catalog.app(id).getString("name") + " · versionCode " + version
                + "\n\n次の署名付きリポジトリからインデックスと APK を取得します。配布先へ IP 等が伝わります。\n"
                + update.disclosure(id, version);
        new AlertDialog.Builder(this).setTitle("アプリの取得を確認").setMessage(description)
                .setNegativeButton("キャンセル", null)
                .setPositiveButton("取得して確認", (dialog, choice) -> installProduct(update, catalog, id, installed))
                .show();
        return true;
    }

    private void installProduct(StoreFdroidUpdate update, Catalog catalog, String id, boolean installed) {
        if (installing) return;
        installing = true;
        new Thread(() -> {
            try {
                int result = update.install(this, catalog, id, installed, apk -> commitConfirmedApk(catalog, id, apk));
                if (result == IAwaiUpdateInstaller.UPDATED) message("更新しました。");
                else if (result != IAwaiUpdateInstaller.REQUIRES_USER_ACTION) message("OS が更新を拒否しました。");
            } catch (Exception failure) {
                android.util.Log.w("AwaiStore", "Signed repository install did not complete", failure);
                message("署名付きリポジトリからの追加・更新を確認できませんでした。");
            } finally {
                installing = false;
            }
        }, "awai-fdroid-install").start();
    }
}
