package network.awai.hataraku.core;

/**
 * A stop somebody pressed. It counts at once, and is cleared only when it is on the disk. Whoever starts something hands in
 * the count of the moment the person pressed for it, from before any lock, any signature and any wait for the disk. When a
 * stop came after that, nothing starts.
 */
final class Press {
    private String what;
    private int count;
    /** "withdraw" goes further than "pause", so a pause does not take its place. */
    synchronized void stop(String kind) { if (!"withdraw".equals(what)) what = kind; count++; }
    /** Ends only what is about to start. */
    synchronized void cancel() { count++; }
    synchronized String what() { return what; }
    synchronized int count() { return count; }
    synchronized void still(int before) { if (count != before) throw new IllegalStateException(STOPPED); }
    synchronized void written(int before) { if (count == before) what = null; }
    static final String STOPPED = "stopped-meanwhile";
}
