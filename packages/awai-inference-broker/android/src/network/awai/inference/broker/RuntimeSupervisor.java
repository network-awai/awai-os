package network.awai.inference.broker;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.concurrent.TimeUnit;

/**
 * Keeps the in-VM runtime process alive for as long as the broker service lives
 * (AWAI-4361 item 3, F-B1).
 *
 * A watcher thread waits on the process. When it exits without {@link #stop()}, the supervisor
 * restarts it after an exponential backoff (1 s, 2 s, 4 s ... capped at 60 s). More than
 * {@link #MAX_RESTARTS_IN_WINDOW} restarts inside {@link #RESTART_WINDOW_MS} is a crash loop:
 * the supervisor stops trying and reports {@link State#FAILED}, and the broker answers
 * RUNTIME_UNAVAILABLE instead of hammering the device. A missing executable is FAILED at once.
 *
 * Only process state is recorded. No output of the runtime is read or logged.
 */
public final class RuntimeSupervisor {
    public static final long INITIAL_BACKOFF_MS = 1_000L;
    public static final long MAX_BACKOFF_MS = 60_000L;
    public static final int MAX_RESTARTS_IN_WINDOW = 5;
    public static final long RESTART_WINDOW_MS = 5 * 60_000L;
    public static final long STOP_GRACE_MS = 3_000L;

    public enum State { IDLE, RUNNING, BACKOFF, FAILED, STOPPED }

    /** Starts one runtime process. */
    public interface Starter {
        Process start() throws Exception;

        /** False if the runtime cannot be started at all (e.g. the executable is not packaged). */
        boolean available();
    }

    /** Clock and sleeper, injectable for tests. */
    public interface Clock {
        long nowMs();

        void sleepMs(long ms) throws InterruptedException;
    }

    public static final Clock SYSTEM_CLOCK = new Clock() {
        @Override
        public long nowMs() {
            return System.currentTimeMillis();
        }

        @Override
        public void sleepMs(long ms) throws InterruptedException {
            Thread.sleep(ms);
        }
    };

    private final Starter starter;
    private final Clock clock;
    private final Deque<Long> restarts = new ArrayDeque<>();
    private State state = State.IDLE;
    private Process process;
    private Thread watcher;
    private int starts;
    private String lastExit = "";
    private boolean stopRequested;

    public RuntimeSupervisor(Starter starter, Clock clock) {
        if (starter == null || clock == null) {
            throw new IllegalArgumentException("starter and clock are required");
        }
        this.starter = starter;
        this.clock = clock;
    }

    /** Starts the runtime and the watcher. Idempotent while running. */
    public synchronized State start() {
        if (watcher != null && watcher.isAlive()) {
            return state;
        }
        stopRequested = false;
        if (!starter.available()) {
            state = State.FAILED;
            lastExit = "executable-missing";
            return state;
        }
        watcher = new Thread(this::superviseLoop, "awai-runtime-supervisor");
        watcher.setDaemon(true);
        state = State.BACKOFF;
        watcher.start();
        return state;
    }

    private void superviseLoop() {
        long backoff = INITIAL_BACKOFF_MS;
        boolean first = true;
        while (true) {
            synchronized (this) {
                if (stopRequested) {
                    state = State.STOPPED;
                    return;
                }
                if (!first) {
                    long now = clock.nowMs();
                    while (!restarts.isEmpty() && now - restarts.peekFirst() > RESTART_WINDOW_MS) {
                        restarts.removeFirst();
                    }
                    if (restarts.size() >= MAX_RESTARTS_IN_WINDOW) {
                        state = State.FAILED;
                        lastExit = lastExit + ";crash-loop";
                        return;
                    }
                    restarts.addLast(now);
                }
            }
            Process p;
            try {
                p = starter.start();
            } catch (Exception e) {
                p = null;
                synchronized (this) {
                    lastExit = "start-failed:" + e.getClass().getSimpleName();
                }
            }
            if (p != null) {
                synchronized (this) {
                    if (stopRequested) {
                        p.destroy();
                        state = State.STOPPED;
                        return;
                    }
                    process = p;
                    starts++;
                    state = State.RUNNING;
                }
                long startedAt = clock.nowMs();
                int code;
                try {
                    code = p.waitFor();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    synchronized (this) {
                        state = stopRequested ? State.STOPPED : State.FAILED;
                    }
                    return;
                }
                synchronized (this) {
                    process = null;
                    lastExit = "exit:" + code;
                    if (stopRequested) {
                        state = State.STOPPED;
                        return;
                    }
                    // A run longer than the window resets the backoff: it was healthy.
                    if (clock.nowMs() - startedAt > RESTART_WINDOW_MS) {
                        backoff = INITIAL_BACKOFF_MS;
                    }
                }
            }
            first = false;
            synchronized (this) {
                if (stopRequested) {
                    state = State.STOPPED;
                    return;
                }
                state = State.BACKOFF;
            }
            try {
                clock.sleepMs(backoff);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                synchronized (this) {
                    state = stopRequested ? State.STOPPED : State.FAILED;
                }
                return;
            }
            backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
        }
    }

    /** Stops the runtime (SIGTERM, then SIGKILL after a grace period) and the watcher. */
    public void stop() {
        Process p;
        Thread w;
        synchronized (this) {
            stopRequested = true;
            p = process;
            w = watcher;
        }
        if (p != null) {
            p.destroy();
            try {
                if (!p.waitFor(STOP_GRACE_MS, TimeUnit.MILLISECONDS)) {
                    p.destroyForcibly();
                }
            } catch (InterruptedException e) {
                p.destroyForcibly();
                Thread.currentThread().interrupt();
            }
        }
        if (w != null) {
            w.interrupt();
            try {
                w.join(STOP_GRACE_MS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        synchronized (this) {
            state = State.STOPPED;
            process = null;
        }
    }

    public synchronized State getState() {
        return state;
    }

    /** Number of times the runtime process was started (1 + restarts). */
    public synchronized int getStarts() {
        return starts;
    }

    /** Last exit reason: "exit:N", "start-failed:...", "executable-missing", optionally ";crash-loop". */
    public synchronized String getLastExit() {
        return lastExit;
    }

    public synchronized boolean isRunning() {
        return state == State.RUNNING && process != null && process.isAlive();
    }

    /** Non-sensitive status fields for getBrokerStatus(). */
    public synchronized String toStatusJson() {
        return "{\"runtimeState\":\"" + state.name().toLowerCase(java.util.Locale.ROOT)
                + "\",\"runtimeStarts\":" + starts
                + ",\"runtimeLastExit\":\"" + lastExit.replaceAll("[^A-Za-z0-9:;_-]", "") + "\"}";
    }
}
