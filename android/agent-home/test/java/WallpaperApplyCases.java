package network.awai.home;

import java.util.ArrayList;
import java.util.List;

/** The Appearance screen is recreated (new system colours) before, after or long after the wallpaper result. */
public final class WallpaperApplyCases {
    private static void check(boolean ok, String name) { if (!ok) throw new AssertionError(name); }

    public static void main(String[] args) {
        List<String> old = new ArrayList<>(), next = new ArrayList<>();

        WallpaperApply after = new WallpaperApply();
        after.attach(() -> old.add(after.result()));
        check(old.isEmpty(), "a new screen shows no result");
        check(after.start() && !after.start(), "one request at a time");
        after.finish("applied");
        after.detach();
        after.attach(() -> next.add(after.result()));
        check(old.equals(List.of("applied")) && next.equals(List.of("applied")), "recreated after the result");

        old.clear(); next.clear();
        check(after.start() && after.result() == null, "a second request clears the old result");
        after.detach();
        after.attach(() -> next.add(after.result()));
        check(next.isEmpty() && !after.start(), "recreated while running: still running, nothing shown yet");
        after.finish("failed");
        check(old.isEmpty() && next.equals(List.of("failed")), "the result reaches the new screen only");

        next.clear();
        check(after.start(), "ready for another request");
        after.detach();
        after.finish("applied");
        check(next.isEmpty(), "a closed screen hears nothing");
        System.out.println("OK");
    }
}
