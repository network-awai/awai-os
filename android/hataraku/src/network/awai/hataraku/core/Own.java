package network.awai.hataraku.core;

import java.io.IOException;

/**
 * Whether the machine answers its own programs. It listens on 127.0.0.1 only and sends nothing, so it takes no agreement: it
 * is on from the first start, until somebody switches it off. "Off" counts from the press on, also while the disk does not
 * take it; {@link #settle} writes it later.
 */
public final class Own {
    private final Store store;
    private final Press halt = new Press();
    public Own(Store store) { this.store = store; }

    public boolean on() { return halt.what() == null && !"off".equals(Json.str(store.read(), "own")); }
    /** Whether an "off" is not on the disk yet. */
    public boolean unsettled() { return halt.what() != null; }
    public void set(boolean on) throws IOException {
        if (!on) halt.stop("off");
        synchronized (this) { int n = halt.count(); if (on) { store.write(s -> s.put("own", "on")); halt.written(n); } else settle(); }
    }
    public synchronized void settle() throws IOException { int n = halt.count(); if (halt.what() != null) { store.write(s -> s.put("own", "off")); halt.written(n); } }
}
