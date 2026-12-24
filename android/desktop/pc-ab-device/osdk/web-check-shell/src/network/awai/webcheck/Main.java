package network.awai.webcheck;

import android.graphics.Bitmap;
import android.util.Log;
import android.webkit.*;
import org.json.JSONObject;

/**
 * Opens one https address in the device's WebView for `cuttlefish-app-check` (AWAI-4687) and writes one JSON line per
 * event to the log under the tag `awai-webcheck`: every host asked, every load error, every console error, and what the
 * page offers a person. It changes nothing in the page and answers no request itself.
 */
public class Main extends android.app.Activity {
  private static final String FACTS = "(function(){var q=function(s){return Array.prototype.filter.call(document.querySelectorAll(s),"
      + "function(e){return e.getClientRects().length>0}).length};return JSON.stringify({title:document.title.slice(0,120),"
      + "text:(document.body?document.body.innerText:'').trim().length,fields:q('input:not([type=hidden]),textarea,select,[contenteditable=true]'),"
      + "buttons:q('button,[role=button],input[type=submit],summary'),scripts:document.scripts.length,links:q('a[href]'),"
      + "saved:(function(){try{return localStorage.length}catch(e){return -1}})(),path:location.pathname,"
      + "loading:/読み込み中|読込中|ロード中|\\bloading\\b/i.test(document.body?document.body.innerText:'')})})()";

  static void say(Object... kv) {
    try {
      JSONObject o = new JSONObject();
      for (int i = 0; i < kv.length; i += 2) o.put((String) kv[i], kv[i + 1]);
      Log.i("awai-webcheck", o.toString());
    } catch (org.json.JSONException e) { throw new IllegalStateException(e); }
  }

  static void ask(WebResourceRequest r) {
    String scheme = r.getUrl().getScheme();
    if ("https".equals(scheme) || "http".equals(scheme) || "wss".equals(scheme)) say("event", "request", "host", String.valueOf(r.getUrl().getHost()));
  }

  @Override protected void onCreate(android.os.Bundle b) {
    super.onCreate(b);
    WebView w = new WebView(this);
    setContentView(w);
    android.net.Uri at = getIntent().getData();
    if (at == null || !"https".equals(at.getScheme())) { say("event", "refused"); return; }
    WebSettings s = w.getSettings();
    s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true); s.setAllowFileAccess(false); s.setAllowContentAccess(false);
    ServiceWorkerController.getInstance().setServiceWorkerClient(new ServiceWorkerClient() {
      @Override public WebResourceResponse shouldInterceptRequest(WebResourceRequest r) { ask(r); return null; }
    });
    w.setWebChromeClient(new WebChromeClient() {
      @Override public boolean onConsoleMessage(ConsoleMessage m) {
        if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) say("event", "console-error", "text", cut(m.message()), "line", m.lineNumber());
        return true;
      }
    });
    w.setWebViewClient(new WebViewClient() {
      @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) { ask(r); return null; }
      @Override public void onPageStarted(WebView v, String url, Bitmap i) { say("event", "started"); }
      @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
        say("event", "load-error", "main", r.isForMainFrame(), "host", String.valueOf(r.getUrl().getHost()), "text", cut(String.valueOf(e.getDescription())));
      }
      @Override public void onReceivedHttpError(WebView v, WebResourceRequest r, WebResourceResponse e) {
        say("event", "http-error", "main", r.isForMainFrame(), "host", String.valueOf(r.getUrl().getHost()), "path", cut(String.valueOf(r.getUrl().getPath())), "status", e.getStatusCode());
      }
      @Override public void onPageFinished(WebView v, String url) {
        say("event", "finished");
        for (int ms : new int[] {1500, 5000, 12000, 25000}) v.postDelayed(() -> v.evaluateJavascript(FACTS, j -> {
          try { say("event", "facts", "facts", new JSONObject((String) new org.json.JSONTokener(j).nextValue())); }
          catch (org.json.JSONException | ClassCastException e) { say("event", "facts-unreadable"); }
        }), ms);
      }
    });
    w.loadUrl(at.toString());
  }

  static String cut(String s) { return s.length() > 200 ? s.substring(0, 200) : s; }
}
