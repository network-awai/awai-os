package network.awai.platform;

/** Host names the app never contacts and never lists. The names are kept as SHA-256 values of one label each. */
final class ExcludedHosts {
    private static final int LENGTH = 4;
    private static final String LABEL = "7aa0e2fc166ed080ac951c6cb15e9ae305217f4a041490cb404143eef7e1cb0a";

    private ExcludedHosts() {}

    /** True when the label, in any case, is an excluded one. */
    static boolean label(String label) {
        return label.length() == LENGTH && LABEL.equals(KikenSaitoJson.sha256Hex(lower(label)));
    }

    /** True when a label of the host, from the given one on, is an excluded one. */
    static boolean contains(String host, int from) {
        String[] labels = host.split("\\.", -1);
        for (int i = from; i < labels.length; i++) if (label(labels[i])) return true;
        return false;
    }

    /** ASCII only: no other letter may turn into one of the name. */
    private static String lower(String label) {
        StringBuilder out = new StringBuilder(label);
        for (int i = 0; i < out.length(); i++) {
            char c = out.charAt(i);
            if (c >= 'A' && c <= 'Z') out.setCharAt(i, (char) (c + 32));
        }
        return out.toString();
    }
}
