package network.awai.hataraku.core;

/**
 * A stop somebody pressed. It counts at once, and is cleared only when it is on the disk. Whoever writes takes the count
 * before and gives it back after, so a press that came in the meantime stays.
 */
final class Press {
    private String what;
    private int count;
    /** "withdraw" goes further than "pause", so a pause does not take its place. */
    synchronized void stop(String kind) { if (!"withdraw".equals(what)) what = kind; count++; }
    synchronized String what() { return what; }
    synchronized int count() { return count; }
    synchronized void written(int before) { if (count == before) what = null; }
}
