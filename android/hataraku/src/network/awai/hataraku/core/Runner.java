package network.awai.hataraku.core;

import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Keeps the network side going: reads the mailbox and calls the machine's clock. One job at a time. */
public final class Runner implements AutoCloseable {
    private final Node node;
    private final Mail mail;
    private final ExecutorService jobs;
    private volatile boolean closed;
    /** Whether the mailbox is open right now; for the screen. */
    public volatile boolean connected;

    public Runner(Node node, Mail mail, ExecutorService jobs) {
        this.node = node; this.mail = mail; this.jobs = jobs;
        thread("mailbox", () -> {
            for (long rest = 1000; !closed; rest = Math.min(rest * 2, 60_000)) {
                long from = System.nanoTime();
                try { mail.read(node.topic(), () -> connected = true, node::onLetter); } catch (IOException | RuntimeException e) { /* the line is cut; again below */ }
                connected = false;
                if (System.nanoTime() - from > 5_000_000_000L) rest = 1000;
                rest(rest);
            }
        });
        thread("clock", () -> { while (!closed) { try { node.tick(); } catch (IOException | RuntimeException e) { node.lastProblem = "disk-or-line"; } sleep(5000); } });
    }
    private final Object bell = new Object();
    private void rest(long ms) { synchronized (bell) { try { bell.wait(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); } } }
    /** The network is there again, or it is another one: read the mailbox now. */
    public void again() { mail.close(); synchronized (bell) { bell.notifyAll(); } }
    public static ExecutorService oneAtATime() { return Executors.newSingleThreadExecutor(r -> { Thread t = new Thread(r, "jobs"); t.setDaemon(true); return t; }); }
    private static void thread(String name, Runnable r) { Thread t = new Thread(r, name); t.setDaemon(true); t.start(); }
    static void sleep(long ms) { try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); } }
    @Override public void close() { closed = true; again(); jobs.shutdownNow(); }
}
