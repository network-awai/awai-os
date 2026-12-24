package network.awai.home;

/**
 * One wallpaper request and its result, for the main thread only. The Appearance screen hands this object to its next
 * instance: a new wallpaper changes the Material You colours, Android then recreates the screen, and the result line
 * was lost when it lived in the old screen's view (S67-D1).
 */
final class WallpaperApply {
    private boolean running;
    private String result;
    private Runnable screen;

    /** False while an earlier request still runs. */
    boolean start(){if(running)return false;running=true;result=null;return true;}
    /** The string key to show. It reaches the screen that is there now, or the next one to attach. */
    void finish(String key){running=false;result=key;if(screen!=null)screen.run();}
    /** The current screen; it hears a result that is already there at once. */
    void attach(Runnable show){screen=show;if(result!=null)show.run();}
    void detach(){screen=null;}
    /** The string key, not the text, so a screen recreated for a new language shows it in that language. */
    String result(){return result;}
}
