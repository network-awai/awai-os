package network.awai.home;

import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** Only a foreground, unlocked Home can request or receive a page of previews. */
public final class SavedSearch {
    private final SessionVault vault;
    private final WebView view;
    private final String document;
    private final ExecutorService worker=Executors.newSingleThreadExecutor();
    private volatile boolean closed;
    private volatile String latest;

    SavedSearch(SessionVault vault, WebView view, String document) {
        this.vault=vault;
        this.view=view;
        this.document=document;
    }
    private boolean foreground() {
        return !closed && view.isShown() && view.hasWindowFocus()
            && document.equals(view.getUrl()) && vault.unlocked();
    }

    @JavascriptInterface public void search(String id,String term,int page,String openIds) {
        if (closed || id==null || !id.matches("[a-f0-9-]{36}") || term==null || term.length()>120
            || openIds==null || openIds.length()>1048576) return;
        latest=id;
        view.post(() -> {
            if (!id.equals(latest) || !foreground()) return;
            worker.execute(() -> {
                if (!id.equals(latest)) return;
                String data=vault.search(term,page,openIds);
                view.post(() -> {
                    if (!id.equals(latest) || !foreground()) return;
                    latest=null;
                    view.evaluateJavascript("window.awaiSavedMatches?.("+JSONObject.quote(id)+","+
                        (data==null?"null":JSONObject.quote(data))+")",null);
                });
            });
        });
    }
    void hide() {
        latest=null;
        if (document.equals(view.getUrl())) view.evaluateJavascript("window.awaiHideSearch?.()",null);
    }
    void close() {
        closed=true;
        latest=null;
        worker.shutdownNow();
        view.removeJavascriptInterface("AwaiSavedSearch");
    }
}
