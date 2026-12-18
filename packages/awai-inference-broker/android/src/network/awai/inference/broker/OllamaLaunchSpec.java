package network.awai.inference.broker;

import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Command line and environment for the in-VM Ollama runtime that the broker starts itself
 * (AWAI-4361 items 2 and 3).
 *
 * The runtime is the APK-packaged {@code libollama.so} in the broker's own nativeLibraryDir.
 * It listens only on the broker-private UDS ({@code unix://<files>/runtime/ollama.sock}), keeps
 * models in the broker's private files directory, and finds {@code libllama_server.so} next to
 * itself (see patches/ollama-v0.40.21-broker-uds.patch).
 *
 * The environment never inherits the broker process environment: it is built from fixed keys
 * only, so no proxy, credential or debug variable reaches the runtime.
 */
public final class OllamaLaunchSpec {
    public static final String EXECUTABLE_NAME = "libollama.so";
    public static final String MODELS_SUBDIR = "models";

    /**
     * AWAI-4361 item 2 (D-1, Slices 62-63): without these, libllama_server.so grew by
     * +326..424 MB per turn; with them the growth over 10 turns was +1.93 MB (-99.5%).
     * No rebuild of the runtime is needed.
     */
    public static final Map<String, String> MEMORY_ENV;

    static {
        Map<String, String> m = new LinkedHashMap<>();
        m.put("LLAMA_ARG_CACHE_RAM", "0");
        m.put("LLAMA_ARG_CTX_CHECKPOINTS", "0");
        m.put("OLLAMA_CONTEXT_LENGTH", "2048");
        m.put("OLLAMA_NUM_PARALLEL", "1");
        m.put("OLLAMA_MAX_LOADED_MODELS", "1");
        m.put("OLLAMA_FLASH_ATTENTION", "1");
        m.put("OLLAMA_NOPRUNE", "1");
        m.put("OLLAMA_NO_CLOUD", "1");
        m.put("SCUDO_OPTIONS", "release_to_os_interval_ms=0");
        MEMORY_ENV = Collections.unmodifiableMap(m);
    }

    private static final String[] FORBIDDEN_PREFIXES = {
        "/data/local/tmp", "/sdcard", "/storage", "/mnt",
    };

    private final List<String> command;
    private final Map<String, String> environment;
    private final File executable;
    private final File workingDirectory;

    private OllamaLaunchSpec(
            List<String> command, Map<String, String> environment, File executable, File workingDirectory) {
        this.command = command;
        this.environment = environment;
        this.executable = executable;
        this.workingDirectory = workingDirectory;
    }

    /**
     * Builds the spec from the broker's own directories.
     *
     * @throws IllegalArgumentException if a directory is relative, contains "..", or lies in a
     *     shared location (/data/local/tmp, /sdcard, /storage, /mnt)
     */
    public static OllamaLaunchSpec forBroker(
            File nativeLibraryDir, File filesDir, File cacheDir, File runtimeDir, String socketFilename) {
        String lib = checkedDir("nativeLibraryDir", nativeLibraryDir);
        String files = checkedDir("filesDir", filesDir);
        String cache = checkedDir("cacheDir", cacheDir);
        String runtime = checkedDir("runtimeDir", runtimeDir);
        if (socketFilename == null || !socketFilename.matches("[A-Za-z0-9._-]{1,64}")
                || socketFilename.startsWith(".")) {
            throw new IllegalArgumentException("invalid socket filename");
        }
        File exe = new File(lib, EXECUTABLE_NAME);
        List<String> cmd = new ArrayList<>();
        cmd.add(exe.getPath());
        cmd.add("serve");

        Map<String, String> env = new LinkedHashMap<>();
        env.put("OLLAMA_HOST", "unix://" + runtime + "/" + socketFilename);
        env.put("OLLAMA_MODELS", files + "/" + MODELS_SUBDIR);
        env.put("OLLAMA_VULKAN", "1");
        env.put("HOME", files);
        env.put("TMPDIR", cache);
        env.put("LD_LIBRARY_PATH", lib);
        env.putAll(MEMORY_ENV);
        return new OllamaLaunchSpec(
                Collections.unmodifiableList(cmd), Collections.unmodifiableMap(env), exe, new File(files));
    }

    private static String checkedDir(String label, File dir) {
        if (dir == null) {
            throw new IllegalArgumentException(label + " is missing");
        }
        String p = dir.getPath();
        if (!dir.isAbsolute() || p.contains("..") || p.indexOf('\0') >= 0) {
            throw new IllegalArgumentException(label + " must be an absolute path without ..");
        }
        for (String bad : FORBIDDEN_PREFIXES) {
            if (p.equals(bad) || p.startsWith(bad + "/")) {
                throw new IllegalArgumentException(label + " must be broker-private, not " + bad);
            }
        }
        while (p.length() > 1 && p.endsWith("/")) {
            p = p.substring(0, p.length() - 1);
        }
        return p;
    }

    public List<String> getCommand() {
        return command;
    }

    /** The complete environment of the runtime process (not merged with the broker's). */
    public Map<String, String> getEnvironment() {
        return environment;
    }

    public File getExecutable() {
        return executable;
    }

    public File getWorkingDirectory() {
        return workingDirectory;
    }

    /** Starts the runtime: a fresh environment, stdout/stderr discarded (they may echo prompts). */
    public Process start() throws java.io.IOException {
        ProcessBuilder pb = new ProcessBuilder(command);
        pb.environment().clear();
        pb.environment().putAll(environment);
        pb.directory(workingDirectory);
        pb.redirectErrorStream(true);
        pb.redirectOutput(ProcessBuilder.Redirect.to(new File("/dev/null")));
        pb.redirectInput(ProcessBuilder.Redirect.PIPE);
        return pb.start();
    }
}
