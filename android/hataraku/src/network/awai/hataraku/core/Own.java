package network.awai.hataraku.core;

import java.io.IOException;

/**
 * Whether the machine answers its own programs. It listens on 127.0.0.1 only and sends nothing, so it takes no agreement: it
 * is on from the first start, until somebody switches it off. "Off" counts from {@link #stop} on, also while the disk does
 * not take it; {@link #settle} writes it.
 */
public final class Own {
    private final Store store;
    private final Press halt = new Press();
    public Own(Store store) { this.store = store; }

    private boolean stored() { return !"off".equals(Json.str(store.read(), "own")); }
    public boolean on() { return halt.what() == null && stored(); }
    /** Whether the disk would bring back what was switched off. */
    public boolean unsettled() { return halt.what() != null && stored(); }
    /** Take it when the person presses, and hand it to {@link #start}. */
    public int pressed() { return halt.count(); }
    public void start(int pressed) throws IOException {
        synchronized (this) { halt.still(pressed); store.write(s -> s.put("own", "on")); halt.written(pressed); }
    }
    public void stop() { halt.stop("off"); }
    public synchronized void settle() throws IOException { int n = halt.count(); if (unsettled()) store.write(s -> s.put("own", "off")); halt.written(n); }
}
