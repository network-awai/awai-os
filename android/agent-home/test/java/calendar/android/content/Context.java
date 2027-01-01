package android.content;

import android.content.pm.PackageManager;
import android.content.res.AssetManager;

/** One app's view: its own name and assets, and the packages of the device. */
public class Context {
    private final String name;
    private final PackageManager packages;
    private final AssetManager assets;

    public Context(String name, PackageManager packages, AssetManager assets) {
        this.name = name;
        this.packages = packages;
        this.assets = assets;
    }

    public String getPackageName() { return name; }
    public PackageManager getPackageManager() { return packages; }
    public AssetManager getAssets() { return assets; }
    public ContentResolver getContentResolver() { return new ContentResolver(); }
}
