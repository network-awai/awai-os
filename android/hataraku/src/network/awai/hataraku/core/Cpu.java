package network.awai.hataraku.core;

import java.util.Arrays;

/** Which of its two CPU libraries the model engine took, in one of four fixed sentences for the log (AWAI-5104). The engine chooses by itself. */
public final class Cpu {
    private Cpu() {}
    public static final String FAST = "libggml-cpu-fast.so";

    /** `library` is the file the engine says it loaded, `cpuinfo` the text of `/proc/cpuinfo`, empty when nobody could read it. */
    public static String says(String library, String cpuinfo) {
        if (library.equals(FAST)) return "fast CPU library (AVX2)";
        if (cpuinfo.isEmpty()) return "plain CPU library";
        return cpuinfo.lines().filter(l -> l.startsWith("flags")).limit(1).anyMatch(l -> Arrays.asList(l.split("\\s+")).contains("avx2")) ? "plain CPU library: the fast one did not load" : "plain CPU library: this CPU has no AVX2";
    }
}
