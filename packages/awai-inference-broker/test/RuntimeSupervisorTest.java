package network.awai.inference.broker;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Host tests for OllamaLaunchSpec and RuntimeSupervisor (AWAI-4361 items 2 and 3). */
public final class RuntimeSupervisorTest {
    private static int failures;

    private static void check(String name, boolean ok) {
        System.out.println((ok ? "PASS: " : "FAIL: ") + name);
        if (!ok) {
            failures++;
        }
    }

    /** A process that exits when released (or at once with exitNow). */
    private static final class FakeProcess extends Process {
        private final CountDownLatch done = new CountDownLatch(1);
        private volatile int code = 0;
        volatile boolean destroyed;

        FakeProcess(boolean exitNow, int exitCode) {
            code = exitCode;
            if (exitNow) {
                done.countDown();
            }
        }

        @Override
        public OutputStream getOutputStream() {
            return new ByteArrayOutputStream();
        }

        @Override
        public InputStream getInputStream() {
            return new ByteArrayInputStream(new byte[0]);
        }

        @Override
        public InputStream getErrorStream() {
            return new ByteArrayInputStream(new byte[0]);
        }

        @Override
        public int waitFor() throws InterruptedException {
            done.await();
            return code;
        }

        @Override
        public boolean waitFor(long timeout, TimeUnit unit) throws InterruptedException {
            return done.await(timeout, unit);
        }

        @Override
        public int exitValue() {
            if (done.getCount() > 0) {
                throw new IllegalThreadStateException();
            }
            return code;
        }

        @Override
        public void destroy() {
            destroyed = true;
            code = 143;
            done.countDown();
        }

        @Override
        public boolean isAlive() {
            return done.getCount() > 0;
        }
    }

    private static final class FakeClock implements RuntimeSupervisor.Clock {
        final List<Long> sleeps = new ArrayList<>();
        long now = 1_000_000L;

        @Override
        public synchronized long nowMs() {
            return now;
        }

        @Override
        public void sleepMs(long ms) {
            synchronized (this) {
                sleeps.add(ms);
                now += ms;
            }
        }
    }

    private static boolean waitUntil(java.util.function.BooleanSupplier cond) throws InterruptedException {
        for (int i = 0; i < 200; i++) {
            if (cond.getAsBoolean()) {
                return true;
            }
            Thread.sleep(10);
        }
        return cond.getAsBoolean();
    }

    public static void main(String[] args) throws Exception {
        File lib = new File("/data/app/~~x/network.awai.inference.broker-1/lib/arm64");
        File files = new File("/data/user/0/network.awai.inference.broker/files");
        File cache = new File("/data/user/0/network.awai.inference.broker/cache");
        File runtime = new File(files, "runtime");

        // 1. Launch spec
        OllamaLaunchSpec spec = OllamaLaunchSpec.forBroker(lib, files, cache, runtime, "ollama.sock");
        Map<String, String> env = spec.getEnvironment();
        check("command is nativeLibraryDir/libollama.so serve",
                spec.getCommand().equals(List.of(lib.getPath() + "/libollama.so", "serve")));
        check("OLLAMA_HOST is the broker-private UDS",
                ("unix://" + runtime.getPath() + "/ollama.sock").equals(env.get("OLLAMA_HOST")));
        boolean allMemory = true;
        for (Map.Entry<String, String> e : OllamaLaunchSpec.MEMORY_ENV.entrySet()) {
            allMemory &= e.getValue().equals(env.get(e.getKey()));
        }
        check("all 9 item-2 memory variables are set", allMemory && OllamaLaunchSpec.MEMORY_ENV.size() == 9);
        check("LLAMA_ARG_CACHE_RAM=0 and SCUDO release_to_os_interval_ms=0",
                "0".equals(env.get("LLAMA_ARG_CACHE_RAM"))
                        && "release_to_os_interval_ms=0".equals(env.get("SCUDO_OPTIONS")));
        check("models stay in broker files", (files.getPath() + "/models").equals(env.get("OLLAMA_MODELS")));
        check("environment is closed (no PATH, no proxy, no inherited keys)",
                !env.containsKey("PATH") && !env.containsKey("HTTPS_PROXY") && env.size() == 6 + 9);
        check("environment is immutable", isImmutable(env));

        // 2. Rejected locations
        check("rejects /data/local/tmp runtime dir",
                rejects(() -> OllamaLaunchSpec.forBroker(lib, files, cache, new File("/data/local/tmp/r"), "ollama.sock")));
        check("rejects /sdcard files dir",
                rejects(() -> OllamaLaunchSpec.forBroker(lib, new File("/sdcard/x"), cache, runtime, "ollama.sock")));
        check("rejects relative path", rejects(() -> OllamaLaunchSpec.forBroker(new File("lib"), files, cache, runtime, "ollama.sock")));
        check("rejects .. in path",
                rejects(() -> OllamaLaunchSpec.forBroker(lib, new File("/data/user/0/x/../y"), cache, runtime, "ollama.sock")));
        check("rejects socket name with a slash", rejects(() -> OllamaLaunchSpec.forBroker(lib, files, cache, runtime, "../s")));

        // 3. Missing executable
        RuntimeSupervisor missing = new RuntimeSupervisor(new RuntimeSupervisor.Starter() {
            @Override
            public Process start() {
                throw new AssertionError("must not start");
            }

            @Override
            public boolean available() {
                return false;
            }
        }, new FakeClock());
        check("missing executable is FAILED without a start",
                missing.start() == RuntimeSupervisor.State.FAILED && missing.getStarts() == 0
                        && missing.getLastExit().equals("executable-missing"));

        // 4. Crash loop: the runtime exits at once every time
        FakeClock loopClock = new FakeClock();
        final int[] started = {0};
        RuntimeSupervisor loop = new RuntimeSupervisor(new RuntimeSupervisor.Starter() {
            @Override
            public Process start() {
                started[0]++;
                return new FakeProcess(true, 1);
            }

            @Override
            public boolean available() {
                return true;
            }
        }, loopClock);
        loop.start();
        check("crash loop ends in FAILED", waitUntil(() -> loop.getState() == RuntimeSupervisor.State.FAILED));
        check("crash loop: 1 start + 5 restarts", loop.getStarts() == 1 + RuntimeSupervisor.MAX_RESTARTS_IN_WINDOW);
        check("backoff doubles from 1 s",
                loopClock.sleeps.subList(0, 5).equals(List.of(1000L, 2000L, 4000L, 8000L, 16000L)));
        check("last exit names the crash loop", loop.getLastExit().equals("exit:1;crash-loop"));
        check("status JSON has no free text",
                loop.toStatusJson().equals("{\"runtimeState\":\"failed\",\"runtimeStarts\":6,\"runtimeLastExit\":\"exit:1;crash-loop\"}"));

        // 5. Restart after one crash, then stop
        FakeClock clock = new FakeClock();
        final List<FakeProcess> procs = new ArrayList<>();
        RuntimeSupervisor sup = new RuntimeSupervisor(new RuntimeSupervisor.Starter() {
            @Override
            public Process start() {
                synchronized (procs) {
                    FakeProcess p = new FakeProcess(false, 0);
                    procs.add(p);
                    return p;
                }
            }

            @Override
            public boolean available() {
                return true;
            }
        }, clock);
        sup.start();
        check("runtime RUNNING after start", waitUntil(sup::isRunning));
        check("start is idempotent while running", sup.start() == RuntimeSupervisor.State.RUNNING && sup.getStarts() == 1);
        procs.get(0).code = 137;
        procs.get(0).done.countDown(); // killed from outside (e.g. LMK)
        check("killed runtime is restarted", waitUntil(() -> sup.getStarts() == 2 && sup.isRunning()));
        check("restart waited the initial backoff", clock.sleeps.equals(List.of(1000L)));
        sup.stop();
        check("stop -> STOPPED and the runtime is destroyed",
                sup.getState() == RuntimeSupervisor.State.STOPPED && procs.get(1).destroyed);
        Thread.sleep(50);
        check("no restart after stop", sup.getStarts() == 2 && procs.size() == 2);

        System.out.println(failures == 0 ? "ALL RuntimeSupervisor TESTS PASSED" : failures + " FAILED");
        System.exit(failures == 0 ? 0 : 1);
    }

    private static boolean isImmutable(Map<String, String> env) {
        try {
            env.put("X", "y");
            return false;
        } catch (UnsupportedOperationException e) {
            return true;
        }
    }

    private static boolean rejects(Runnable r) {
        try {
            r.run();
            return false;
        } catch (IllegalArgumentException e) {
            return true;
        }
    }
}
