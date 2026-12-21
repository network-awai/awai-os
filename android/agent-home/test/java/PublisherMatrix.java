package network.awai.platform;

/** Exercises the generated Android predicate without substituting keys or installing product packages. */
public final class PublisherMatrix {
    public static int verify() {
        String[] names = {"network.awai.home", "network.itonami.app", "network.awai.murakumo",
            "network.awai.store", "network.awai.gaka", "network.itonami.syachi", null};
        String home = "c1bb6041453636e7c872303e9d3bb7d5e35291b8de79582adc17ba37aedfecfb";
        String ipc = "24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4";
        String store = "424f814de7f56a3302f38dcb5a72ed14c2eb7692816a435145dfbc4493f849d5";
        String[] digests = {home, ipc, store, null, ""};
        String[] signer = {home, ipc, ipc, store};
        int count = 0;
        for (int i = 0; i < names.length; i++) for (int j = 0; j < names.length; j++)
            for (String a : digests) for (String b : digests) {
                boolean edge = (i == 0 && j >= 1 && j <= 3) || (i == 3 && j == 0);
                boolean expected = edge && signer[i].equals(a) && signer[j].equals(b);
                if (expected != SessionPublishers.accepts(names[i], a, names[j], b))
                    throw new AssertionError("Publisher pair " + i + " / " + j);
                count++;
            }
        return count;
    }
    public static void main(String[] args) { System.out.println(verify()); }
}
