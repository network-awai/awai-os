package network.awai.hataraku;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import java.util.LinkedHashMap;
import java.util.Map;
import network.awai.hataraku.core.Lan;

/** Where this computer is in the owner's network: its address on the cable, or else on Wi-Fi. Never on a VPN or on mobile data. */
final class Place {
    private final Context context;
    private final Map<Network, LinkProperties> cable = new LinkedHashMap<>(), wifi = new LinkedHashMap<>();

    /** @param changed called when an address came or went */
    Place(Context c, Runnable changed) {
        context = c;
        watch(NetworkCapabilities.TRANSPORT_ETHERNET, cable, changed);
        watch(NetworkCapabilities.TRANSPORT_WIFI, wifi, changed);
    }
    private void watch(int kind, Map<Network, LinkProperties> all, Runnable changed) {
        NetworkRequest r = new NetworkRequest.Builder().addTransportType(kind).addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN).build();
        context.getSystemService(ConnectivityManager.class).registerNetworkCallback(r, new ConnectivityManager.NetworkCallback() {
            @Override public void onLinkPropertiesChanged(Network n, LinkProperties p) { synchronized (all) { all.put(n, p); } changed.run(); }
            @Override public void onLost(Network n) { synchronized (all) { all.remove(n); } changed.run(); }
        });
    }
    boolean allowed() { return context.checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED; }
    /** Null while there is no private address, or Android was not allowed to let other computers in. */
    Lan.Place now() {
        if (!allowed()) return null;
        Lan.Place p = first(cable);
        return p != null ? p : first(wifi);
    }
    private static Lan.Place first(Map<Network, LinkProperties> all) {
        synchronized (all) {
            for (LinkProperties p : all.values()) for (LinkAddress a : p.getLinkAddresses()) if (Lan.isPrivate(a.getAddress())) return new Lan.Place(a.getAddress(), a.getPrefixLength());
            return null;
        }
    }
}
