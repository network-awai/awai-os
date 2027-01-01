package network.awai.platform;

import java.net.InetAddress;
import java.util.Locale;

/**
 * The one Java definition of "is this host private?": an outgoing request never goes to one. It answers as
 * packages/awai-private-host/private-host.mts does; SagiBougyoV2GuardTest asks it about the same list of hosts.
 * Takes the host of a URL or an address that a name resolved to; whoever connects asks about both.
 */
final class PrivateHosts {
    private PrivateHosts() {}

    static boolean contains(String rawHost) {
        String host = rawHost.toLowerCase(Locale.ROOT);
        if (host.isEmpty() || "localhost".equals(host) || "instance-data".equals(host) || host.endsWith(".localhost")
                || host.endsWith(".local") || host.endsWith(".internal") || isObfuscatedIpLiteral(host)) return true;
        int[] ipv4 = parseIpv4Octets(host);
        return ipv4 != null ? isPrivateIpv4(ipv4) : isPrivateIpv6(host);
    }

    private static int[] parseIpv4Octets(String host) {
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) return null;
        int[] nums = new int[4];
        for (int i = 0; i < 4; i++) {
            String p = parts[i];
            if (p.isEmpty() || p.length() > 3) return null;
            for (int j = 0; j < p.length(); j++) {
                if (p.charAt(j) < '0' || p.charAt(j) > '9') return null;
            }
            int v = Integer.parseInt(p);
            if (v < 0 || v > 255) return null;
            nums[i] = v;
        }
        return nums;
    }

    private static boolean isPrivateIpv4(int[] o) {
        int a = o[0];
        int b = o[1];
        if (a == 0) return true; // 0.0.0.0/8
        if (a == 10) return true; // 10.0.0.0/8
        if (a == 127) return true; // 127.0.0.0/8
        if (a == 169 && b == 254) return true; // 169.254.0.0/16 (incl. 169.254.169.254)
        if (a == 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
        if (a == 192 && b == 168) return true; // 192.168.0.0/16
        if (a == 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10
        if (a == 192 && b == 0) return true; // 192.0.0.0/16
        if (a == 198 && (b == 18 || b == 19)) return true; // 198.18.0.0/15
        if (a >= 224) return true; // multicast/reserved
        return false;
    }

    private static boolean isPrivateIpv6(String rawHost) {
        String h = rawHost.toLowerCase(Locale.ROOT);
        if (h.startsWith("[") && h.endsWith("]")) {
            h = h.substring(1, h.length() - 1);
        }
        int zoneIdx = h.indexOf('%');
        if (zoneIdx >= 0) h = h.substring(0, zoneIdx);
        if (!h.contains(":")) return false;
        byte[] b;
        try {
            b = InetAddress.getByName(h).getAddress(); // a literal: no name is looked up
        } catch (Exception e) {
            return true;
        }
        // Contract explicitly blocks ::ffff:0:0/96 (IPv4-mapped IPv6) fail-closed; Java turns it into IPv4.
        if (b.length != 16) return true;
        int first = group(b, 0);
        if ((first & 0xfe00) == 0xfc00) return true; // fc00::/7 (ULA)
        if (first >= 0xfe80) return true; // fe80::/10 (link-local), fec0::/10 (old site-local), ff00::/8 (multicast)
        if (first == 0x100 && zeros(b, 2, 8)) return true; // 100::/64 (discard)
        // An IPv4 address inside: 6to4 2002:, NAT64 64:ff9b::, `::a.b.c.d` (also `::` and `::1`), ::ffff:0:a.b.c.d
        int inside = first == 0x2002 ? 2
                : (first == 0x64 && group(b, 2) == 0xff9b && zeros(b, 4, 12))
                        || zeros(b, 0, 12)
                        || (zeros(b, 0, 8) && group(b, 8) == 0xffff && zeros(b, 10, 12)) ? 12 : -1;
        return inside >= 0 && isPrivateIpv4(new int[] {
                b[inside] & 0xff, b[inside + 1] & 0xff, b[inside + 2] & 0xff, b[inside + 3] & 0xff});
    }

    private static int group(byte[] b, int at) {
        return (b[at] & 0xff) << 8 | (b[at + 1] & 0xff);
    }

    private static boolean zeros(byte[] b, int from, int to) {
        for (int i = from; i < to; i++) if (b[i] != 0) return false;
        return true;
    }

    private static boolean isObfuscatedIpLiteral(String host) {
        if (host.matches("^\\d+$") || host.matches("(?i)^0x[0-9a-f]+$")) return true;
        String[] parts = host.split("\\.", -1);
        if (parts.length >= 2 && parts.length <= 4) {
            boolean allNumeric = true;
            boolean hasObfuscation = parts.length != 4;
            for (int i = 0; i < parts.length; i++) {
                String p = parts[i];
                if (!p.matches("(?i)^(0x[0-9a-f]+|0[0-7]+|\\d+)$")) {
                    allNumeric = false;
                    break;
                }
                if (p.toLowerCase(Locale.ROOT).startsWith("0x") || (p.length() > 1 && p.startsWith("0"))) {
                    hasObfuscation = true;
                }
            }
            if (allNumeric && hasObfuscation) return true;
        }
        return false;
    }
}
