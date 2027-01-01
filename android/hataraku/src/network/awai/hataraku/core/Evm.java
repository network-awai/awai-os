package network.awai.hataraku.core;

import java.math.BigInteger;

/** The address of a secp256k1 key, for the test wallet. Android has the curve in no key store and Keccak nowhere. */
public final class Evm {
    private Evm() {}
    private static final BigInteger P = new BigInteger("fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f", 16), N = new BigInteger("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141", 16), TWO = BigInteger.TWO, THREE = BigInteger.valueOf(3);
    private static final BigInteger[] G = {new BigInteger("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798", 16), new BigInteger("483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8", 16)};

    /** A fresh secret, 32 bytes. */
    public static byte[] secret() {
        for (;;) { byte[] b = Crypto.unhex(Crypto.random(32)); BigInteger k = new BigInteger(1, b); if (k.signum() > 0 && k.compareTo(N) < 0) return b; }
    }
    public static String address(byte[] secret) {
        BigInteger k = new BigInteger(1, secret);
        if (k.signum() == 0 || k.compareTo(N) >= 0) throw new IllegalArgumentException("not-a-secret");
        BigInteger[] sum = null, p = G;
        for (int i = 0; i < k.bitLength(); i++, p = add(p, p)) if (k.testBit(i)) sum = sum == null ? p : add(sum, p);
        byte[] h = keccak256(Crypto.join(wide(sum[0]), wide(sum[1])));
        return "0x" + Crypto.hex(java.util.Arrays.copyOfRange(h, 12, 32));
    }
    private static BigInteger[] add(BigInteger[] a, BigInteger[] b) {
        BigInteger s = a[0].equals(b[0]) ? a[0].pow(2).multiply(THREE).multiply(a[1].multiply(TWO).modInverse(P)) : b[1].subtract(a[1]).multiply(b[0].subtract(a[0]).modInverse(P));
        BigInteger x = s.pow(2).subtract(a[0]).subtract(b[0]).mod(P);
        return new BigInteger[] {x, s.multiply(a[0].subtract(x)).subtract(a[1]).mod(P)};
    }
    private static byte[] wide(BigInteger n) { return Crypto.unhex(String.format("%064x", n)); }

    /** Keccak-256 with the padding of Ethereum (01), not that of SHA-3 (06). */
    public static byte[] keccak256(byte[] in) {
        final int rate = 136;
        byte[] m = java.util.Arrays.copyOf(in, (in.length / rate + 1) * rate);
        m[in.length] ^= 1; m[m.length - 1] ^= (byte) 0x80;
        long[] a = new long[25];
        for (int at = 0; at < m.length; at += rate) {
            for (int i = 0; i < rate; i++) a[i / 8] ^= (m[at + i] & 255L) << 8 * (i % 8);
            permute(a);
        }
        byte[] out = new byte[32];
        for (int i = 0; i < 32; i++) out[i] = (byte) (a[i / 8] >>> 8 * (i % 8));
        return out;
    }
    private static void permute(long[] a) {
        int bits = 1;
        for (int round = 0; round < 24; round++) {
            long[] c = new long[5];
            for (int i = 0; i < 25; i++) c[i % 5] ^= a[i];
            for (int i = 0; i < 25; i++) a[i] ^= c[(i + 4) % 5] ^ Long.rotateLeft(c[(i + 1) % 5], 1);
            long moved = a[1];
            for (int t = 1, x = 1, y = 0; t <= 24; t++) {
                int ny = (2 * x + 3 * y) % 5; x = y; y = ny;
                long next = a[x + 5 * y];
                a[x + 5 * y] = Long.rotateLeft(moved, t * (t + 1) / 2 % 64);
                moved = next;
            }
            for (int y = 0; y < 25; y += 5) {
                long[] r = java.util.Arrays.copyOfRange(a, y, y + 5);
                for (int x = 0; x < 5; x++) a[y + x] = r[x] ^ ~r[(x + 1) % 5] & r[(x + 2) % 5];
            }
            for (int j = 0; j < 7; j++) {
                if ((bits & 1) != 0) a[0] ^= 1L << (1 << j) - 1;
                bits = bits << 1 ^ (bits >> 7) * 0x171;
            }
        }
    }
}
