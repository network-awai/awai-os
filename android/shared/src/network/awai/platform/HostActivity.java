package network.awai.platform;

import android.app.*;
import android.app.role.RoleManager;
import network.awai.systembars.SystemBars;
import android.content.*;
import android.content.pm.*;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.*;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.*;
import android.provider.Settings;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

/** Narrow native adapter for a bundled, shared browser client. No remote UI or arbitrary commands. */
public abstract class HostActivity extends Activity {
    public static final String ORIGIN = "https://appassets.androidplatform.net";
    /** Shared upper bound for pinned APK count (matches OnlinePins.MAX_APPS, LatestPointer.MAX_APPS, and online.js). */
    public static final int MAX_ONLINE_PIN_APPS = OnlinePins.MAX_APPS;
    /** Torihiki devnet: one fixed host. Reads are exact GET routes (the account id is the only variable value);
     *  the only write is POST /tx with no query (mirrors torihiki.js, AWAI-491). */
    static final String TORIHIKI_HOST = "torihiki-node.04-feasts-minded.workers.dev";
    static boolean torihikiHost(Uri u){
        return "https".equals(u.getScheme())&&TORIHIKI_HOST.equals(u.getHost())&&(u.getPort()==-1||u.getPort()==443)&&u.getUserInfo()==null&&u.getEncodedFragment()==null;
    }
    static boolean torihikiRead(Uri u){
        if(!torihikiHost(u))return false;
        String path=u.getEncodedPath(),query=u.getEncodedQuery();
        return ("/head".equals(path)&&query==null)||("/market".equals(path)&&"id=1".equals(query))||("/book".equals(path)&&"market=1&depth=15".equals(query))
            ||("/account".equals(path)&&query!=null&&query.matches("id=[1-9][0-9]{5,13}"))
            ||("/trades".equals(path)&&"market=1".equals(query))
            ||("/candles".equals(path)&&("market=1&span=1".equals(query)||"market=1&span=10".equals(query)||"market=1&span=50".equals(query)));
    }
    static boolean torihikiTx(Uri u){ return torihikiHost(u)&&"/tx".equals(u.getEncodedPath())&&u.getEncodedQuery()==null; }
    static final String BURAUZA_PACKAGE = "network.awai.burauza";
    static final String BURAUZA_SIGNER_META = "network.awai.burauza.signer_sha256";
    private static final String KNOWN_DEBUG_SIGNER = "2507930b6c21b3c1cd0655527227dba75772096eff85e887bfcce2fb25b49b29";
    static boolean isValidPublisherPin(String sha256) {
        if (sha256 == null || !sha256.matches("[0-9a-f]{64}")) return false;
        if (KNOWN_DEBUG_SIGNER.equals(sha256)) return false;
        boolean allZero = true, allF = true;
        for (int i = 0; i < 64; i++) {
            char c = sha256.charAt(i);
            if (c != '0') allZero = false;
            if (c != 'f') allF = false;
        }
        return !allZero && !allF;
    }
    static boolean isAllowedAccountLinkParts(String scheme, String host, int port, String userInfo, String path, String query, String fragment) {
        if (!"https".equals(scheme) || (port != -1 && port != 443) || userInfo != null) return false;
        if ("awai.network".equals(host)) {
            return "/link/".equals(path) && query == null && fragment != null && fragment.matches("[A-Za-z0-9_-]{1,4000}");
        }
        if ("auth.awai.network".equals(host)) {
            return path != null && !path.contains("..") && !path.contains("//")
                    && path.matches("/(?:(?:register|login|link|passkey|recover|account|device)(?:/[A-Za-z0-9._-]{1,128})*)?/?")
                    && (query == null || query.matches("[A-Za-z0-9._~=&%-]{1,1024}"))
                    && (fragment == null || fragment.matches("[A-Za-z0-9_-]{0,4000}"));
        }
        return false;
    }
    static boolean isAllowedAccountLinkUri(Uri uri) {
        if (uri == null) return false;
        String authority = uri.getEncodedAuthority();
        if (authority == null || authority.indexOf('@') >= 0) return false;
        return isAllowedAccountLinkParts(uri.getScheme(), uri.getHost(), uri.getPort(), uri.getUserInfo(),
                uri.getEncodedPath(), uri.getEncodedQuery(), uri.getEncodedFragment());
    }
    private String readBurauzaSignerPin() {
        try {
            ApplicationInfo self = getPackageManager().getApplicationInfo(getPackageName(), PackageManager.GET_META_DATA);
            if (self.metaData == null) return null;
            String raw = self.metaData.getString(BURAUZA_SIGNER_META);
            if (raw == null) return null;
            String normalized = raw.trim().replace(":", "").toLowerCase(Locale.ROOT);
            return isValidPublisherPin(normalized) ? normalized : null;
        } catch (Exception unavailable) {
            return null;
        }
    }
    private boolean isVerifiedBurauzaAvailable(Intent viewIntent) {
        String expected = readBurauzaSignerPin();
        if (expected == null) return false;
        try {
            PackageManager pm = getPackageManager();
            PackageInfo info = pm.getPackageInfo(BURAUZA_PACKAGE, PackageManager.GET_SIGNING_CERTIFICATES);
            ApplicationInfo app = info.applicationInfo;
            if (!BURAUZA_PACKAGE.equals(info.packageName) || app == null || !app.enabled || info.signingInfo == null
                    || (app.flags & (ApplicationInfo.FLAG_DEBUGGABLE | ApplicationInfo.FLAG_SUSPENDED)) != 0) return false;
            Signature[] signers = info.signingInfo.getApkContentsSigners();
            if (signers == null || signers.length != 1) return false;
            if (!expected.equals(Integrity.sha256(signers[0].toByteArray()))) return false;
            Intent explicit = new Intent(viewIntent).setPackage(BURAUZA_PACKAGE);
            ResolveInfo resolved = pm.resolveActivity(explicit, PackageManager.MATCH_DEFAULT_ONLY);
            return resolved != null && resolved.activityInfo != null && resolved.activityInfo.exported
                    && BURAUZA_PACKAGE.equals(resolved.activityInfo.packageName);
        } catch (Exception unavailable) {
            return false;
        }
    }
    protected WebView web;
    private KikenSaitoWebViewGuard kikenSaitoGuard;
    private KikenSaitoWebViewKanshi kikenSaitoKanshi;
    private volatile SagiBougyoGaibuShokai.HogoEgressConfig sagiBougyoEgressConfig =
            SagiBougyoGaibuShokai.HogoEgressConfig.defaultReviewedHybrid();
    private final List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> gaibuShokaiReceipts =
            new ArrayList<>();
    private Set<String> assets;
    private final Set<String> onlineUrls=new HashSet<>();
    /** ready, offline or invalid: why the Store may or may not download (AWAI-4156). Never holds a URL. */
    private volatile String onlineState=OnlinePins.OFFLINE;
    private JSONArray cachedApps;
    private boolean ready;
    private android.os.ResultReceiver launchReceipt;
    private StoreScrollReview storeReview;
    private boolean offerStoreReview;
    private void endStoreReview() {
        if (storeReview != null) { storeReview.close(); storeReview = null; }
    }
    private boolean sessionResumed;
    private boolean fixedLaunchReceiver() { return "store".equals(mode()) || "yotei".equals(mode()); }
    private void takeLaunchReceipt(Intent intent, boolean reuse) {
        endStoreReview();
        if ("home".equals(mode())) return;
        launchReceipt = fixedLaunchReceiver() ? SessionLaunch.take(this, intent, reuse)
            : ScreenVisibility.take(this, intent, reuse);
        offerStoreReview = launchReceipt != null && "store".equals(mode())
            && intent.getBooleanExtra(SessionLaunch.STORE_REVIEW, false);
        if (offerStoreReview) intent.removeExtra(SessionLaunch.STORE_REVIEW);
    }
    private void receiptIfVisible() {
        if (launchReceipt == null || !sessionResumed || !ready || !pageVisible || !pageDrawn
            || !SessionLaunch.visible(this, web)) return;
        if (!fixedLaunchReceiver()) {
            if (ScreenVisibility.report(this, web, launchReceipt)) launchReceipt = null;
            return;
        }
        android.os.ResultReceiver receiver = launchReceipt;
        launchReceipt = null;
        if (offerStoreReview) {
            offerStoreReview = false;
            storeReview = new StoreScrollReview(this, web);
            receiver.send(Activity.RESULT_OK, storeReview.channel());
        } else receiver.send(Activity.RESULT_OK, null);
    }
    // Removing Stop on DOWN must not let the same gesture select the item underneath.
    private boolean consumingStoreStop;
    @Override public boolean dispatchTouchEvent(MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
            consumingStoreStop = storeReview != null && storeReview.takeOver();
        }
        if (!consumingStoreStop) return super.dispatchTouchEvent(event);
        if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) consumingStoreStop = false;
        return true;
    }
    @Override public boolean dispatchGenericMotionEvent(MotionEvent event) {
        if (event.getActionMasked() == MotionEvent.ACTION_SCROLL && storeReview != null && storeReview.takeOver()) return true;
        return super.dispatchGenericMotionEvent(event);
    }
    @Override public void onWindowFocusChanged(boolean focused) {
        if (!focused && storeReview != null) storeReview.takeOver();
        super.onWindowFocusChanged(focused);
        if (focused && launchReceipt != null && web != null) web.post(this::receiptIfVisible);
    }
    // AWAI-4358 D38: a system color palette (Material You) or other assets-path change relaunches the activity; the
    // page then started over on Home and lost an open All apps and its search. The page reports its route and query
    // (keepView); they go through onSaveInstanceState and are handed back once after the relaunch (takeRestoredView).
    private volatile String keptRoute, keptQuery; private String restoredView;
    // AWAI-4358 D62: a font-size or language change still relaunches the activity; the page also keeps a small UI state
    // (Torihiki's tab, Yotei's open form draft) that goes the same way. On-device only; bounded to 4096 characters.
    private volatile String keptState;
    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); if(keptRoute!=null){out.putString("awai.route",keptRoute);out.putString("awai.query",keptQuery==null?"":keptQuery);if(keptState!=null)out.putString("awai.state",keptState);} }
    // AWAI-4358 (D8): keep the system splash until the WebView has committed visible content. Without this the splash
    // left at the activity's first frame and the empty window background showed for 120-140 ms before the page painted.
    // The hold is bounded so a page that never commits cannot keep the splash up; a timeout is logged, not hidden.
    static final long SPLASH_HOLD_MAX_MS = 2000;
    private volatile boolean pageVisible;
    // AWAI-4358 D84: Yotei and Torihiki start on an empty page (no Awai OS startup mark, see build.py). Their own splash
    // stays on top of the page, which draws underneath, until the loaded page is ready to be drawn. Bounded like the hold.
    private boolean pageDrawn; private android.window.SplashScreenView splashView;
    private void dropSplash() { if(splashView!=null){splashView.remove();splashView=null;} }
    private FrameLayout frame;
    private int nightMode;
    /** AWAI-4358 D78: the locales the cached app labels were loaded in; a language change drops them. */
    private android.os.LocaleList shownLocales;
    protected volatile boolean installing;
    protected abstract String mode();
    protected void attachSessionInterface(WebView view) {}
    protected boolean isSessionDocument(Uri url) { return false; }
    protected boolean requiresAccountPreferences(String action, int stage, boolean pc) { return false; }
    protected void showAccountPreferences(Runnable afterSave) {}
    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (saved == null) takeLaunchReceipt(getIntent(), false);
        if("yotei".equals(mode())||"torihiki".equals(mode()))getSplashScreen().setOnExitAnimationListener(v->{splashView=v;if(pageDrawn)dropSplash();else v.postDelayed(this::dropSplash,SPLASH_HOLD_MAX_MS);});
        shownLocales=getResources().getConfiguration().getLocales();
        // AWAI-4358 D62: carry the saved view forward until the page reports again, so a second relaunch that comes before
        // the relaunched page has loaded (font size changed and back) still saves it.
        if(saved!=null&&saved.getString("awai.route")!=null){keptRoute=saved.getString("awai.route");keptQuery=saved.getString("awai.query","");keptState=saved.getString("awai.state");}
        if(saved!=null&&saved.getString("awai.route")!=null){try{restoredView=new JSONObject().put("route",saved.getString("awai.route")).put("query",saved.getString("awai.query","")).put("state",saved.getString("awai.state","")).toString();}catch(JSONException ignored){}}
        getWindow().setDecorFitsSystemWindows(false);
        // The bars are drawn over the decor view (edge-to-edge), following the
        // device theme through the shared library (AWAI-3443). awai_background
        // is the palette background, the same color as the lib's canonical
        // light/dark backgrounds, so the lib's default matches the frame.
        SystemBars.applyForUiMode(this, getResources().getConfiguration());
        frame = new FrameLayout(this); nightMode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK; frame.setBackgroundColor(getColor(getResources().getIdentifier("awai_background","color",getPackageName())));
        network.awai.webview.FormServiceOff.apply(); web = new WebView(this); web.setBackgroundColor(Color.TRANSPARENT);
        if((getApplicationInfo().flags&android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE)!=0)WebView.setWebContentsDebuggingEnabled(true);
        frame.addView(web, new FrameLayout.LayoutParams(-1,-1));
        frame.setOnApplyWindowInsetsListener((view, insets)->{
            android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
            view.setPadding(bars.left,bars.top,bars.right,Math.max(bars.bottom,ime.bottom)); return insets;
        });
        setContentView(frame);
        final View content = findViewById(android.R.id.content);
        final long holdStart = SystemClock.uptimeMillis();
        content.getViewTreeObserver().addOnPreDrawListener(new ViewTreeObserver.OnPreDrawListener() {
            @Override public boolean onPreDraw() {
                long held = SystemClock.uptimeMillis() - holdStart;
                if (!pageVisible && held < SPLASH_HOLD_MAX_MS) return false;
                content.getViewTreeObserver().removeOnPreDrawListener(this);
                android.util.Log.i("AwaiHost", (pageVisible ? "splash released at first page commit after " : "splash hold timed out after ") + held + " ms");
                return true;
            }
        });
        try { assets = new HashSet<>(Arrays.asList(new String(Integrity.read(getAssets().open("assets.list"),65536),StandardCharsets.UTF_8).split("\n"))); }
        catch (Exception e) { fail(Strings.get(this, "awai_assets_unreadable")); return; }
        if("store".equals(mode())){
            try(InputStream pinsStream=getAssets().open("online-pins.json")){
                String pinsJson=new String(Integrity.read(pinsStream,OnlinePins.MAX_BYTES),StandardCharsets.UTF_8);
                OnlinePins.LoadResult loaded=OnlinePins.loadAllowlist(pinsJson,id->{Catalog.assetFor(id);Catalog.onlineFileFor(id);});
                onlineState=loaded.state;
                if(loaded.error!=null){
                    onlineUrls.clear();
                    android.util.Log.e("AwaiStore","online pins rejected: "+loaded.error);
                }else{
                    onlineUrls.addAll(loaded.allowedUrls);
                }
            }catch(FileNotFoundException absent){
                // Offline build without online-pins.json asset: remain fail-closed without logging an error.
            }catch(Exception invalid){
                onlineState=OnlinePins.INVALID;
                onlineUrls.clear();
                android.util.Log.e("AwaiStore","online pins rejected: "+OnlinePins.errorSummary(invalid));
            }
        }
        WebSettings s = web.getSettings(); s.setBlockNetworkLoads(onlineUrls.isEmpty()&&!"home".equals(mode())&&!"torihiki".equals(mode())); s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false); s.setAllowContentAccess(false); s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportMultipleWindows(false); s.setBuiltInZoomControls(true); s.setDisplayZoomControls(false);
        s.setUseWideViewPort(true); s.setLoadWithOverviewMode(true);
        PackageInfo webview = WebView.getCurrentWebViewPackage();
        try { if (webview != null && Integer.parseInt(webview.versionName.split("\\.")[0]) < 146)
            s.setTextZoom(Math.round(getResources().getConfiguration().fontScale*100)); }
        catch (Exception ignored) { s.setTextZoom(Math.round(getResources().getConfiguration().fontScale*100)); }
        String savedEgressMode = getSharedPreferences(AwaiCallScreeningService.PREFS_NAME, MODE_PRIVATE)
                .getString(AwaiCallScreeningService.PREF_EGRESS_MODE,
                        SagiBougyoGaibuShokai.HogoEgressMode.REVIEWED_HYBRID.wireValue);
        SagiBougyoGaibuShokai.HogoEgressMode parsedEgress =
                SagiBougyoGaibuShokai.HogoEgressMode.fromWireOrNull(savedEgressMode);
        sagiBougyoEgressConfig = SagiBougyoGaibuShokai.HogoEgressConfig.createDefault(
                parsedEgress != null ? parsedEgress : SagiBougyoGaibuShokai.HogoEgressMode.REVIEWED_HYBRID);
        try {
            File kikenSnap = KikenSaitoSnapshot.resolveSnapshotFile(getFilesDir());
            try {
                // kiken-saito-delta/v1 (AWAI-4497): local-only, fail-closed; a rejected delta
                // leaves the active verified snapshot untouched.
                new KikenSaitoDeltaStore(getFilesDir()).applyPendingLocalDelta();
            } catch (Exception deltaRejected) {
                android.util.Log.e("AwaiKikenSaito", "kiken-saito delta rejected: " + deltaRejected.getMessage());
            }
            if (kikenSnap.isFile()) {
                kikenSaitoGuard = KikenSaitoWebViewGuard.loadFromFilesDir(getFilesDir());
                kikenSaitoKanshi = new KikenSaitoWebViewKanshi(kikenSaitoGuard);
                kikenSaitoKanshi.setEgressMode(sagiBougyoEgressConfig.egressMode.wireValue);
                kikenSaitoKanshi.attachBridge(web, () -> web.loadUrl(ORIGIN + "/awai/index.html"));
            }
        } catch (Exception rejected) {
            kikenSaitoGuard = null;
            kikenSaitoKanshi = null;
            android.util.Log.e("AwaiKikenSaito", "kiken-saito snapshot rejected: " + rejected.getMessage());
        }
        startKikenSaitoDeltaPull();
        web.addJavascriptInterface(new Bridge(), "AwaiHost");
        attachSessionInterface(web);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                if (req != null && req.getUrl() != null && req.isForMainFrame()) {
                    String targetUrl = req.getUrl().toString();
                    if (kikenSaitoGuard != null) {
                        KikenSaitoWebViewGuard.NavigationDecision nav = kikenSaitoGuard.evaluateNavigation(targetUrl, true);
                        if (nav.shouldCancelNavigation()) {
                            view.stopLoading();
                            view.loadDataWithBaseURL(KikenSaitoWebViewKanshi.INTERSTITIAL_ASSET_BASE_URL, nav.interstitialHtml, "text/html", "UTF-8", null);
                            return true;
                        }
                    }
                    KikenSaitoSnapshot snap = kikenSaitoGuard != null ? kikenSaitoGuard.getSnapshot() : null;
                    AwaiAdRegulatorGuard.KoukokuHanteiResult adRes = AwaiAdRegulatorGuard.evaluateAd(
                            new AwaiAdRegulatorGuard.KoukokuInput(targetUrl, Collections.<String>emptyList(), "", "", null),
                            new SagiBougyoGaibuShokai.EvalOptions(sagiBougyoEgressConfig, snap, null, null));
                    recordGaibuReceipts(adRes.externalReceipts);
                    if (adRes.riskTier != KikenSaitoHantei.RiskTier.SAFE && adRes.warningPayload != null) {
                        renderSagiBougyoAlert(view, adRes.hanteiId, adRes.landingHost, adRes.warningPayload, adRes.externalReceipts);
                        return true;
                    }
                }
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl(); String path=u.getEncodedPath();
                if (!req.isForMainFrame()) {
                    String urlStr = u.toString();
                    if ((kikenSaitoGuard != null
                            && kikenSaitoGuard.evaluateSubresource(urlStr, false).shouldReturn403())
                            || AwaiAdRegulatorGuard.shouldBlockMalvertisingSubresource(urlStr, false)) {
                        return KikenSaitoWebViewKanshi.blocked403Response();
                    }
                }
                if(!req.isForMainFrame() && "GET".equals(req.getMethod()) && isSessionDocument(u))return null;
                if("GET".equals(req.getMethod()) && onlineUrls.contains(u.toString()))return null;
                if("torihiki".equals(mode())&&(("GET".equals(req.getMethod())&&torihikiRead(u))||("POST".equals(req.getMethod())&&torihikiTx(u))))
                    return AccountGate.useTorihiki(HostActivity.this) ? null : denied();
                if("home".equals(mode())&&"GET".equals(req.getMethod())&&"https".equals(u.getScheme())
                    &&"relay.awai.network".equals(u.getHost())&&(u.getPort()==-1||u.getPort()==443)
                    &&u.getUserInfo()==null&&u.getEncodedQuery()==null&&u.getEncodedFragment()==null
                    &&path!=null&&path.matches("/(?:v1/)?[0-9a-f]{32}/json"))return null;
                if("home".equals(mode())&&"GET".equals(req.getMethod())&&"https".equals(u.getScheme())&&"appassets.androidplatform.net".equals(u.getHost())
                    &&u.getPort()==-1&&u.getEncodedQuery()==null&&u.getEncodedFragment()==null&&path!=null&&path.matches("/awai/app-icon/[A-Za-z0-9_.]{1,255}/[0-9a-f]{1,8}")){
                    String[] part=path.split("/");byte[] png=appIcon(part[3],part[4]);
                    return png==null?denied():new WebResourceResponse("image/png",null,200,"OK",Collections.singletonMap("Cache-Control","no-store"),new ByteArrayInputStream(png));
                }
                if (!"GET".equals(req.getMethod()) || !"https".equals(u.getScheme()) || !"appassets.androidplatform.net".equals(u.getHost())
                        || u.getPort()!=-1 || u.getEncodedQuery()!=null || u.getEncodedFragment()!=null || path==null || !path.startsWith("/awai/")) return denied();
                String file = path.substring(6);
                if (!assets.contains(file)) return denied();
                try {
                    String mime=file.endsWith(".html")?"text/html":file.endsWith(".js")?"text/javascript":file.endsWith(".css")?"text/css":file.endsWith(".svg")?"image/svg+xml":file.endsWith(".woff2")?"font/woff2":"image/png";
                    return new WebResourceResponse(mime,"UTF-8",200,"OK",Collections.singletonMap("Cache-Control","no-store"),getAssets().open(file));
                } catch (IOException e) { return denied(); }
            }
            @Override public void onPageCommitVisible(WebView view,String url) { pageVisible=true; receiptIfVisible(); }
            @Override public void onPageFinished(WebView view,String url) {
                ready=true;
                view.postVisualStateCallback(0,new WebView.VisualStateCallback() { @Override public void onComplete(long id) { pageDrawn=true; dropSplash(); receiptIfVisible(); } });
            }
            // AWAI-4358 D23: without this, a renderer killed for memory (or crashed) took the whole app process down;
            // Home vanished and the system fell back to another launcher. Drop the dead WebView and rebuild the
            // activity; after 3 losses within a minute show a message instead of rebuilding again.
            @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                android.util.Log.w("AwaiHost","renderer gone (crashed="+detail.didCrash()+")");
                ready=false;
                if(view==web){ ViewGroup parent=(ViewGroup)view.getParent(); if(parent!=null)parent.removeView(view); web=null; }
                view.destroy();
                long now=SystemClock.uptimeMillis();
                if(now-rendererGoneSince>60_000){ rendererGoneSince=now; rendererGoneCount=0; }
                if(++rendererGoneCount>3){ fail(Strings.get(HostActivity.this, "awai_renderer_failed")); return true; }
                if(!isFinishing()&&!isDestroyed())recreate();
                return true;
            }
        });
        if("store".equals(mode()))AutoUpdater.sync(this);
        web.loadUrl(ORIGIN+"/awai/index.html");
        getOnBackInvokedDispatcher().registerOnBackInvokedCallback(0,()->{ if(web==null)return; web.evaluateJavascript("window.awaiBack ? window.awaiBack() : false",result->{ if (!"true".equals(result) && !"home".equals(mode())) finish(); }); });
    }
    private static long rendererGoneSince; private static int rendererGoneCount;
    private static WebResourceResponse denied() { return new WebResourceResponse("text/plain","UTF-8",403,"Blocked",Collections.emptyMap(),new ByteArrayInputStream(new byte[0])); }
    private void fail(String message) { new AlertDialog.Builder(this).setTitle("Awai").setMessage(message).setPositiveButton(Strings.get(this, "awai_close"),(d,w)->finish()).show(); }
    // AWAI-4358 D24: a time zone, clock or 12/24-hour change left Home's clock on the old value until the next minute.
    private final BroadcastReceiver timeChanged = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) { if(ready&&web!=null)web.evaluateJavascript("window.awaiRefresh && window.awaiRefresh(); window.dispatchEvent(new Event('awai:time'))",null); }
    };
    private boolean timeChangedRegistered;
    private final DockApps.CameraWatch cameraWatch = new DockApps.CameraWatch(this,()->{ if(ready&&web!=null)web.evaluateJavascript("window.awaiRefresh && window.awaiRefresh()",null); });
    // AWAI-4358 D37: an app installed, removed, disabled or updated while Home was in front kept the old app list
    // (cachedApps), so a removed app still had a tile that failed to open and a new app had none until Home was left.
    // AWAI-4358 D39: battery saver or animator duration scale 0 (reduce motion), switched while Home was in front
    // (for example from quick settings, which does not pause Home), left the background moving until Home was left.
    private final BroadcastReceiver powerSaveChanged = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) { if(ready&&web!=null)web.evaluateJavascript("window.awaiRefresh && window.awaiRefresh()",null); }
    };
    private final android.database.ContentObserver animatorScaleChanged = new android.database.ContentObserver(new Handler(Looper.getMainLooper())) {
        @Override public void onChange(boolean self) { if(ready&&web!=null)web.evaluateJavascript("window.awaiRefresh && window.awaiRefresh()",null); }
    };
    private final BroadcastReceiver packagesChanged = new BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) { cachedApps=null; if(ready&&web!=null)web.evaluateJavascript("window.awaiRefresh && window.awaiRefresh()",null); }
    };
    @Override protected void onPause() { sessionResumed=false; launchReceipt=null; endStoreReview(); if("store".equals(mode()))ScreenProvider.detach(web); if(timeChangedRegistered){if("home".equals(mode()))cameraWatch.stop();unregisterReceiver(timeChanged);unregisterReceiver(packagesChanged);unregisterReceiver(powerSaveChanged);getContentResolver().unregisterContentObserver(animatorScaleChanged);timeChangedRegistered=false;} if(web!=null)web.evaluateJavascript("window.awaiVisibility && window.awaiVisibility(true)",null); super.onPause(); }
    @Override protected void onResume() { super.onResume(); sessionResumed=true; if (launchReceipt!=null && web!=null) web.post(this::receiptIfVisible); if("store".equals(mode()))ScreenProvider.attach(web); IntentFilter tf=new IntentFilter(Intent.ACTION_TIMEZONE_CHANGED);tf.addAction(Intent.ACTION_TIME_CHANGED);registerReceiver(timeChanged,tf,Context.RECEIVER_NOT_EXPORTED);timeChangedRegistered=true;if("home".equals(mode()))cameraWatch.start();IntentFilter pf=new IntentFilter(Intent.ACTION_PACKAGE_ADDED);pf.addAction(Intent.ACTION_PACKAGE_REMOVED);pf.addAction(Intent.ACTION_PACKAGE_CHANGED);pf.addAction(Intent.ACTION_PACKAGE_REPLACED);pf.addDataScheme("package");registerReceiver(packagesChanged,pf,Context.RECEIVER_NOT_EXPORTED);IntentFilter sf=new IntentFilter(Intent.ACTION_PACKAGES_SUSPENDED);sf.addAction(Intent.ACTION_PACKAGES_UNSUSPENDED);registerReceiver(packagesChanged,sf,Context.RECEIVER_NOT_EXPORTED);registerReceiver(powerSaveChanged,new IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED),Context.RECEIVER_NOT_EXPORTED);getContentResolver().registerContentObserver(Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE),false,animatorScaleChanged);if(ready&&web!=null)web.evaluateJavascript("window.dispatchEvent(new Event('awai:time'))",null); if(web!=null)web.evaluateJavascript("window.awaiVisibility && window.awaiVisibility(false)",null); cachedApps=null; if (ready) web.evaluateJavascript("window.awaiRefresh && window.awaiRefresh()",null); }
    // AWAI-4358 D93: a pinch or Ctrl and + enlarges the page (kept for low vision), and the size stayed through every page
    // and the Home button: at 3x nothing on Home could be read. Home returns to normal size; zoomBy stops at the minimum.
    private void resetZoom(){if(web!=null)web.zoomBy(0.02f);}
    @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent);
        takeLaunchReceipt(intent, true);
        setIntent(intent);if("home".equals(mode()))resetZoom();if(ready&&"home".equals(mode()))web.evaluateJavascript("window.awaiGoHome && window.awaiGoHome()",null); }
    /** Host apps declare configChanges (AWAI-4358 D20/D21): keep the page and re-render so the layout and data follow the new size. */
    // AWAI-4358 D61: uiMode is handled too, so a dark-theme switch keeps the page; re-apply what onCreate read from it.
    @Override public void onConfigurationChanged(Configuration c) { super.onConfigurationChanged(c); if(!c.getLocales().equals(shownLocales)){shownLocales=c.getLocales();cachedApps=null;} int night=c.uiMode&Configuration.UI_MODE_NIGHT_MASK; if(night!=nightMode){nightMode=night;SystemBars.applyForUiMode(this,c);if(frame!=null)frame.setBackgroundColor(getColor(getResources().getIdentifier("awai_background","color",getPackageName())));} if(ready&&web!=null)web.evaluateJavascript("window.awaiRefresh && window.awaiRefresh()",null); }
    @Override public void onTrimMemory(int level) { super.onTrimMemory(level); if(level>=TRIM_MEMORY_UI_HIDDEN)cachedApps=null; }
    // kiken-saito-delta/v1 pull (AWAI-4497): https://yataverse.com/ontology/v2/kiken-saito/latest, then the
    // delta it names, through the store's five fail-closed checks and atomic swap. Off the main thread, at start
    // and every 6 hours; only after the person turned it on (AWAI-4687: it is off until then, and off means no
    // request), for apps that hold INTERNET and while egress is not local-only. A failed pull keeps
    // the active snapshot; an applied delta is used from the next WebView start.
    static final long KIKEN_SAITO_PULL_INTERVAL_MS = 6L * 60 * 60 * 1000;
    private java.util.concurrent.ScheduledExecutorService kikenSaitoPuller;
    private static final String THREAT_LIST_UPDATES_PREF = "threat-list-updates";
    private boolean threatListUpdates() { return getSharedPreferences("host", 0).getBoolean(THREAT_LIST_UPDATES_PREF, false); }
    private synchronized void stopKikenSaitoDeltaPull() {
        if (kikenSaitoPuller != null) { kikenSaitoPuller.shutdownNow(); kikenSaitoPuller = null; }
    }
    private synchronized void startKikenSaitoDeltaPull() {
        if (kikenSaitoPuller != null || !threatListUpdates()) return;
        if (checkSelfPermission(android.Manifest.permission.INTERNET) != PackageManager.PERMISSION_GRANTED) return;
        final File filesDir = getFilesDir();
        kikenSaitoPuller = java.util.concurrent.Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "kiken-saito-pull"); t.setDaemon(true); t.setPriority(Thread.MIN_PRIORITY); return t;
        });
        kikenSaitoPuller.scheduleWithFixedDelay(() -> {
            try {
                if (!threatListUpdates()) return;
                if (sagiBougyoEgressConfig.egressMode == SagiBougyoGaibuShokai.HogoEgressMode.LOCAL_ONLY) return;
                KikenSaitoDeltaPuller.Result r = KikenSaitoDeltaPuller.pull(new KikenSaitoDeltaStore(filesDir), new KikenSaitoHttpsFetcher());
                android.util.Log.i("AwaiKikenSaito", "kiken-saito pull " + r.summary());
            } catch (Throwable unexpected) {
                android.util.Log.e("AwaiKikenSaito", "kiken-saito pull failed: " + unexpected.getClass().getSimpleName());
            }
        }, 0, KIKEN_SAITO_PULL_INTERVAL_MS, java.util.concurrent.TimeUnit.MILLISECONDS);
    }

    @Override protected void onDestroy() { stopKikenSaitoDeltaPull(); if(web!=null){web.removeJavascriptInterface("AwaiHost");web.removeJavascriptInterface(KikenSaitoWebViewKanshi.BRIDGE_NAME);web.destroy();}super.onDestroy(); }
    private void recordGaibuReceipts(List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> receipts) {
        if (receipts == null || receipts.isEmpty()) return;
        synchronized (gaibuShokaiReceipts) {
            gaibuShokaiReceipts.addAll(receipts);
            while (gaibuShokaiReceipts.size() > 64) {
                gaibuShokaiReceipts.remove(0);
            }
        }
        if (kikenSaitoKanshi != null) {
            kikenSaitoKanshi.recordGaibuShokaiReceipts(receipts);
        }
    }
    private void renderSagiBougyoAlert(
            WebView view,
            String hanteiId,
            String targetSummary,
            SagiBougyoGaibuShokai.SagiBougyoWarningPayload payload,
            List<SagiBougyoGaibuShokai.GaibuShokaiReceipt> receipts) {
        if (view == null || payload == null) return;
        List<String> summaries = new ArrayList<>();
        if (receipts != null) {
            for (int i = 0; i < receipts.size(); i++) {
                SagiBougyoGaibuShokai.GaibuShokaiReceipt r = receipts.get(i);
                summaries.add(r.endpointId + " | " + r.kekkaJotai.wireValue + " | " + r.indicatorKind + " | " + r.latencyMs + "ms");
            }
        }
        String html = KikenSaitoKeikokuPage.renderSagiBougyoInterstitialHtml(
                payload.domain.wireValue, payload.domainLabelJa, hanteiId,
                payload.riskTier, payload.confirmationMode, payload.headlineJa, payload.descriptionJa,
                targetSummary, payload.matchedFeeds, payload.reasonsJa, payload.freshnessTimestamp,
                sagiBougyoEgressConfig.egressMode.wireValue, summaries);
        view.stopLoading();
        view.loadDataWithBaseURL(KikenSaitoWebViewKanshi.INTERSTITIAL_ASSET_BASE_URL, html, "text/html", "UTF-8", null);
    }
    private String storageKind(){
        try{return StorageProfile.kind(getFilesDir().getCanonicalPath(),new String(Integrity.read(new FileInputStream("/proc/self/mounts"),1048576),StandardCharsets.UTF_8));}catch(Exception unavailable){return "unknown";}
    }
    private void requireInstallEligibility(Catalog catalog, String id) {
        AccountGate.Decision decision = AccountGate.store(this, catalog, id, AccountGate.Action.INSTALL);
        if (decision != AccountGate.Decision.ALLOW) throw new NotEligible(decision);
    }
    private static final class NotEligible extends SecurityException {
        final AccountGate.Decision decision;
        NotEligible(AccountGate.Decision decision) { super("install-eligibility"); this.decision = decision; }
    }
    /** Why an app was not added or updated, in words a person can act on. */
    private String installRefusal(Exception refused) {
        if (refused instanceof NotEligible) switch (((NotEligible) refused).decision) {
            case UNCLASSIFIED: return Strings.get(this, "store_age_not_approved");
            case ACCOUNT_REQUIRED: return Strings.get(this, "store_age_not_set");
            case AGE_RESTRICTED: return Strings.get(this, "store_age_too_young");
            default: break;
        }
        return Strings.get(this, "store_catalog_or_publisher_invalid");
    }
    private Catalog trustedCatalog() throws Exception { return new Catalog(this); }
    protected final void message(String msg) { getSharedPreferences("host",0).edit().putString("message",msg).apply();runOnUiThread(()->{if(ready)web.evaluateJavascript("window.awaiRefresh && window.awaiRefresh()",null);}); }
    // AWAI-4358 D25: with 122 apps, every snapshot() carried 122 base64 PNG icons (630 KB): 0.8-1.8 s per call even
    // when cached, about 8 s to start Home and 3.7 s to open All apps. The snapshot now carries an icon URL; the page
    // loads it from shouldInterceptRequest (appIcon), which renders each icon once per installed version.
    private JSONArray launchable() throws Exception {
        if(cachedApps!=null)return cachedApps;
        Intent query=new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        PackageManager pm=getPackageManager();
        List<ResolveInfo> found=pm.queryIntentActivities(query,0);
        Map<ResolveInfo,String> labels=new HashMap<>();for(ResolveInfo r:found)labels.put(r,r.loadLabel(pm).toString());
        found.sort((a,b)->labels.get(a).compareToIgnoreCase(labels.get(b)));
        JSONArray out=new JSONArray();Set<String> seen=new HashSet<>();
        // AWAI-4358 (D13): Home does not list (or launch) itself; its own screens open through their own bridge calls.
        for(ResolveInfo r:found){String id=r.activityInfo.packageName;if("home".equals(mode())&&getPackageName().equals(id))continue;if(!seen.add(id))continue;
            // codex:awaios-polyglot-osdk: each entry is a HomeApp of the generated ontology types (the schema the page's
            // @osdk/client engine uses); the bridge still sends the same id/label/icon/paused entry.
            // AWAI-4358 D77: a paused (suspended) app looked like any other until it was opened; Home marks it as launchers do.
            network.awai.osdk.home.HomeApp app=HomeObjects.app(id,labels.get(r),
                ORIGIN+"/awai/app-icon/"+id+"/"+Integer.toHexString(String.valueOf(r.activityInfo.applicationInfo.sourceDir).hashCode()),
                (r.activityInfo.applicationInfo.flags&android.content.pm.ApplicationInfo.FLAG_SUSPENDED)!=0);
            out.put(new JSONObject(HomeObjects.hostEntry(app)));
        }cachedApps=out;return out;
    }
    private static final java.util.concurrent.ConcurrentHashMap<String,byte[]> iconCache=new java.util.concurrent.ConcurrentHashMap<>();
    /** PNG of a launchable app's icon for /awai/app-icon/{package}/{version}; null when the package has no launcher entry. */
    private byte[] appIcon(String id,String version){
        String key=id+"/"+version;byte[] cached=iconCache.get(key);if(cached!=null)return cached;
        try{PackageManager pm=getPackageManager();Intent launch=pm.getLaunchIntentForPackage(id);if(launch==null)return null;
            ResolveInfo r=pm.resolveActivity(launch,0);if(r==null)return null;
            if(!version.equals(Integer.toHexString(String.valueOf(r.activityInfo.applicationInfo.sourceDir).hashCode())))return null;
            Drawable drawable=r.loadIcon(pm);Bitmap image=Bitmap.createBitmap(96,96,Bitmap.Config.ARGB_8888);
            drawable.setBounds(0,0,96,96);drawable.draw(new Canvas(image));ByteArrayOutputStream bytes=new ByteArrayOutputStream();image.compress(Bitmap.CompressFormat.PNG,100,bytes);image.recycle();
            byte[] png=bytes.toByteArray();iconCache.put(key,png);return png;
        }catch(Exception unavailable){return null;}
    }
    /** Home says why an app stays closed and offers the step that helps; the Store keeps its short message. */
    protected void explainClosedApp(String id, LaunchRule.Outcome why, Runnable retry) { message(Strings.get(this, "awai_app_launch_failed")); }
    private void launchPackage(String id) {
        LaunchRule.Outcome why=AccountGate.launch(this,id);
        if(why!=LaunchRule.Outcome.OPEN){explainClosedApp(id,why,()->launchPackage(id));return;}
        try {
            boolean allowed=false;JSONArray list=launchable();for(int i=0;i<list.length();i++)if(id.equals(list.getJSONObject(i).getString("id")))allowed=true;
            if(!allowed)throw new SecurityException();Intent target=getPackageManager().getLaunchIntentForPackage(id);if(target==null)throw new SecurityException();startActivity(target);
        }catch(Exception e){message(Strings.get(this, "awai_app_launch_failed"));}
    }
    private void recordInstalled(JSONObject installed, String id) throws JSONException {
        try { installed.put(id, getPackageManager().getPackageInfo(id, 0).getLongVersionCode()); }
        catch (PackageManager.NameNotFoundException absent) { /* fresh install */ }
    }
    private boolean transitionSetup(String action, int expected, boolean pc) {
        if (!"home".equals(mode())) return false;
        String method = pc ? "pcTransition" : "transition";
        if (requiresAccountPreferences(action, expected, pc)) {
            runOnUiThread(() -> showAccountPreferences(() -> {
                if (invokeSetupTransition(method, action, expected) && ready)
                    web.evaluateJavascript("window.awaiRefresh && window.awaiRefresh()", null);
            }));
            return true;
        }
        boolean moved = invokeSetupTransition(method, action, expected);
        if (moved && ("link-after-setup".equals(action) || (pc && "linked".equals(action)))) // a PC has no later page for the age group (AWAI-181)
            runOnUiThread(() -> showAccountPreferences(null));
        return moved;
    }

    private boolean invokeSetupTransition(String method, String action, int expected) {
        try {
            return (Boolean) Class.forName("network.awai.home.SetupPlatform")
                    .getMethod(method, Context.class, String.class, int.class).invoke(null, this, action, expected);
        } catch (Exception unavailable) {
            return false;
        }
    }
    public final class Bridge {
        @JavascriptInterface public String setupSnapshot(){
            if(!"home".equals(mode()))return "null";
            try{return Class.forName("network.awai.home.SetupPlatform").getMethod("snapshot",android.content.Context.class).invoke(null,HostActivity.this).toString();}
            catch(Exception unavailable){return "null";}
        }
        @JavascriptInterface public String pcSetupSnapshot(){
            if(!"home".equals(mode()))return "null";
            try{return Class.forName("network.awai.home.SetupPlatform").getMethod("pcSnapshot",android.content.Context.class).invoke(null,HostActivity.this).toString();}
            catch(Exception unavailable){return "null";}
        }
        @JavascriptInterface public boolean setupTransition(String action,int expected){
            return transitionSetup(action, expected, false);
        }
        @JavascriptInterface public boolean pcSetupTransition(String action,int expected){
            return transitionSetup(action, expected, true);
        }
        @JavascriptInterface public String evaluateKikenSaitoUrl(String rawUrl) {
            if (kikenSaitoGuard == null || rawUrl == null || rawUrl.length() > 4096) return "{\"ready\":false}";
            try {
                KikenSaitoHantei.HanteiResult r = KikenSaitoHantei.evaluateUrl(rawUrl, kikenSaitoGuard.getSnapshot());
                JSONObject o = new JSONObject();
                o.put("ready", true);
                o.put("hanteiId", r.hanteiId);
                o.put("riskTier", r.riskTier.wireValue);
                o.put("confirmationMode", r.confirmationMode.wireValue);
                o.put("threatCategory", r.threatCategory);
                o.put("allowlisted", r.allowlisted);
                o.put("sharedHostingMode", r.sharedHostingMode);
                o.put("zeroEgressVerified", r.zeroEgressVerified);
                o.put("matchedFeeds", new JSONArray(r.matchedFeeds));
                o.put("snapshotUpdatedAt", kikenSaitoGuard.getSnapshot().compiledAt);
                if (r.warningPayload != null) {
                    o.put("headlineJa", r.warningPayload.headlineJa);
                }
                return o.toString();
            } catch (Exception unavailable) { return "{\"ready\":false}"; }
        }
        @JavascriptInterface public boolean getThreatListUpdates() { return threatListUpdates(); }
        /** The person's choice on Home. Returns what is stored now; turning it off ends the schedule at once. */
        @JavascriptInterface public boolean setThreatListUpdates(boolean on) {
            if (!"home".equals(mode())) return threatListUpdates();
            getSharedPreferences("host", 0).edit().putBoolean(THREAT_LIST_UPDATES_PREF, on).commit();
            if (threatListUpdates()) startKikenSaitoDeltaPull(); else stopKikenSaitoDeltaPull();
            return threatListUpdates();
        }
        @JavascriptInterface public String getSagiBougyoEgressMode() {
            return sagiBougyoEgressConfig.egressMode.wireValue;
        }
        @JavascriptInterface public boolean setSagiBougyoEgressMode(String modeWire) {
            SagiBougyoGaibuShokai.HogoEgressMode parsed =
                    SagiBougyoGaibuShokai.HogoEgressMode.fromWireOrNull(modeWire);
            if (parsed == null) return false;
            sagiBougyoEgressConfig = SagiBougyoGaibuShokai.HogoEgressConfig.createDefault(parsed);
            getSharedPreferences(AwaiCallScreeningService.PREFS_NAME, MODE_PRIVATE)
                    .edit()
                    .putString(AwaiCallScreeningService.PREF_EGRESS_MODE, parsed.wireValue)
                    .apply();
            if (kikenSaitoKanshi != null) {
                kikenSaitoKanshi.setEgressMode(parsed.wireValue);
            }
            return true;
        }
        @JavascriptInterface public String getGaibuShokaiReceipts() {
            List<Object> serialized = new ArrayList<>();
            synchronized (gaibuShokaiReceipts) {
                for (int i = 0; i < gaibuShokaiReceipts.size(); i++) {
                    serialized.add(gaibuShokaiReceipts.get(i).toJsonMap());
                }
            }
            return KikenSaitoJson.stringify(serialized);
        }
        @JavascriptInterface public String evaluateSagiBougyoAdUrl(String landingUrl, String claimedCompanyName, String adCopyText) {
            if (landingUrl == null || landingUrl.length() > 4096) return "{\"ready\":false}";
            KikenSaitoSnapshot snap = kikenSaitoGuard != null ? kikenSaitoGuard.getSnapshot() : null;
            AwaiAdRegulatorGuard.KoukokuHanteiResult res = AwaiAdRegulatorGuard.evaluateAd(
                    new AwaiAdRegulatorGuard.KoukokuInput(landingUrl, Collections.<String>emptyList(), adCopyText, claimedCompanyName, null),
                    new SagiBougyoGaibuShokai.EvalOptions(sagiBougyoEgressConfig, snap, null, null));
            recordGaibuReceipts(res.externalReceipts);
            return KikenSaitoJson.stringify(res.toJsonMap());
        }
        @JavascriptInterface public String evaluateSagiBougyoSocialProfile(String profileUrl, String claimedOfficialDomain) {
            if (profileUrl == null || profileUrl.length() > 4096) return "{\"ready\":false}";
            AwaiSocialAccountVerifier.AkauntoInput parsed = AwaiSocialAccountVerifier.parseProfileFromUrl(profileUrl);
            if (parsed == null) return "{\"ready\":false,\"reason\":\"UNRECOGNIZED_PROFILE_URL\"}";
            KikenSaitoSnapshot snap = kikenSaitoGuard != null ? kikenSaitoGuard.getSnapshot() : null;
            AwaiSocialAccountVerifier.AkauntoInput withDomain = new AwaiSocialAccountVerifier.AkauntoInput(
                    parsed.platform, parsed.handle, parsed.displayName, parsed.bioText,
                    parsed.bioUrls, parsed.profileUrl, claimedOfficialDomain, null);
            AwaiSocialAccountVerifier.AkauntoHanteiResult res = AwaiSocialAccountVerifier.verifyAccount(
                    withDomain, new SagiBougyoGaibuShokai.EvalOptions(sagiBougyoEgressConfig, snap, null, null));
            recordGaibuReceipts(res.externalReceipts);
            return KikenSaitoJson.stringify(res.toJsonMap());
        }
        @JavascriptInterface public boolean openAccountLink(String address) {
            if(!"home".equals(mode()) || address==null || address.length()>4096)return false;
            Uri uri=Uri.parse(address);
            if(!isAllowedAccountLinkUri(uri))return false; final boolean burauza=AccountGate.canLaunch(HostActivity.this,BURAUZA_PACKAGE);
            runOnUiThread(()->{
                Intent intent=new Intent(Intent.ACTION_VIEW,uri).addCategory(Intent.CATEGORY_BROWSABLE);
                if(burauza&&isVerifiedBurauzaAvailable(intent)) intent.setPackage(BURAUZA_PACKAGE);
                try {startActivity(intent);}
                catch(android.content.ActivityNotFoundException unavailable){message(Strings.get(HostActivity.this, "awai_no_browser_account_link"));}
            });
            return true;
        }
        @JavascriptInterface public void setupSettings(String kind){
            if(!"home".equals(mode()))return;
            runOnUiThread(()->{
                String action="language".equals(kind)?Settings.ACTION_LOCALE_SETTINGS:
                    "network".equals(kind)?Settings.ACTION_WIRELESS_SETTINGS:
                    "wifi".equals(kind)?Settings.ACTION_WIFI_SETTINGS:
                    "ethernet".equals(kind)?Settings.ACTION_SETTINGS:
                    "tether".equals(kind)?Settings.ACTION_WIRELESS_SETTINGS:
                    "datetime".equals(kind)?Settings.ACTION_DATE_SETTINGS:
                    "accessibility".equals(kind)?Settings.ACTION_ACCESSIBILITY_SETTINGS:
                    "lock".equals(kind)?android.app.admin.DevicePolicyManager.ACTION_SET_NEW_PASSWORD:
                    "wallpaper".equals(kind)?Intent.ACTION_SET_WALLPAPER:
                    "screensaver".equals(kind)?Settings.ACTION_DREAM_SETTINGS:
                    "appearance".equals(kind)?Settings.ACTION_SETTINGS:null;
                if(action==null)return;
                try{
                    Intent i=new Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    if("ethernet".equals(kind)) i.putExtra("extra_ethernet_settings",true);
                    startActivity(i);
                }catch(ActivityNotFoundException unavailable){message(Strings.get(HostActivity.this, "awai_settings_not_found"));}
            });
        }
        /** PC / desktop wallpaper: Awai original applies to home + lock (AWAI-4072). */
        @JavascriptInterface public void setAwaiWallpaper(String target){
            if(!"home".equals(mode()))return;
            boolean homeFlag = target==null || "home".equals(target) || "both".equals(target);
            boolean lockFlag = target==null || "lock".equals(target) || "both".equals(target);
            runOnUiThread(()->{
                new Thread(()->{
                    String result;
                    try{
                        android.app.WallpaperManager wm = android.app.WallpaperManager.getInstance(HostActivity.this);
                        if(!wm.isWallpaperSupported()||!wm.isSetWallpaperAllowed()) throw new IllegalStateException();
                        try(java.io.InputStream in=getAssets().open("assets/awai-original-source-wallpaper.png")){
                            int flags=0; if(homeFlag) flags|=android.app.WallpaperManager.FLAG_SYSTEM; if(lockFlag) flags|=android.app.WallpaperManager.FLAG_LOCK;
                            wm.setStream(in,null,false,flags);
                        }
                        result=Strings.get(HostActivity.this, "awai_wallpaper_applied");
                    }catch(Exception e){ result=Strings.get(HostActivity.this, "awai_wallpaper_failed"); }
                    final String msg=result;
                    runOnUiThread(()->message(msg));
                },"awai-wallpaper").start();
            });
        }
        /** Open screensaver / wallpaper picker (Settings-owned). */
        @JavascriptInterface public void openScreensaverSettings(){
            if(!"home".equals(mode()))return;
            runOnUiThread(()->{ try{ startActivity(new Intent(Settings.ACTION_DREAM_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }catch(Exception e){ message(Strings.get(HostActivity.this, "awai_screensaver_open_failed")); } });
        }
        /** AWAI-4349 item 1328: open the Agent access consent screen (network.awai.agentaccess), which shows the pairing
         *  code and addresses. Opening it changes nothing; the person turns access on there. False when it is not installed. */
        @JavascriptInterface public boolean openAgentAccess(){
            if(!"home".equals(mode()))return false;
            Intent i=new Intent().setComponent(new ComponentName("network.awai.agentaccess","network.awai.agentaccess.AgentAccessActivity"));
            if(getPackageManager().resolveActivity(i,0)==null)return false;
            runOnUiThread(()->{ try{ startActivity(i); }catch(ActivityNotFoundException e){ message(Strings.get(HostActivity.this, "awai_settings_not_found")); } });
            return true;
        }
        @JavascriptInterface public void keepView(String route,String query){keptRoute=route;keptQuery=query;}
        @JavascriptInterface public void keepState(String state){keptState=state!=null&&state.length()<=4096?state:null;}
        @JavascriptInterface public String takeRestoredView(){String v=restoredView;restoredView=null;return v;}
        @JavascriptInterface public String snapshot(){try{
            JSONObject o=new JSONObject();o.put("mode",mode());o.put("runtime","android");o.put("apps","home".equals(mode())?launchable():new JSONArray());
            // codex:awaios-polyglot-osdk: the device fields go out through the generated HomeDevice (HomeObjects.deviceWire).
            java.util.Map<String,Object> device=new java.util.HashMap<>();device.put("platform","android");device.put("locale",Strings.locale(HostActivity.this).toLanguageTag());
            // AWAI-4072: expose PC capability for desktop routing (keyboard/mouse, Ethernet).
            try{
                Object pcObj = Class.forName("network.awai.home.SetupPlatform").getMethod("pcSnapshot",android.content.Context.class).invoke(null,HostActivity.this);
                if(pcObj instanceof org.json.JSONObject){
                    org.json.JSONObject pcs=(org.json.JSONObject)pcObj;
                    device.put("isPC",pcs.optBoolean("isPC",false));
                    device.put("hasEthernet",pcs.optBoolean("hasEthernet",false));
                    device.put("hasWifi",pcs.optBoolean("hasWifi",false));
                    o.put("hasTethering",pcs.optBoolean("hasTethering",false));
                }
            }catch(Exception ignored){ device.put("isPC",false); }
            JSONObject installed=new JSONObject();
            if ("store".equals(mode())) {
                try {
                    Catalog catalog = trustedCatalog();
                    JSONArray known = new JSONObject(catalog.json()).getJSONArray("apps");
                    JSONArray eligible = new JSONArray();
                    for (int i = 0; i < known.length(); i++) {
                        String id = known.getJSONObject(i).getString("id");
                        if (AccountGate.store(HostActivity.this, catalog, id, AccountGate.Action.DISPLAY) != AccountGate.Decision.ALLOW) continue;
                        eligible.put(id);
                        recordInstalled(installed, id);
                    }
                    o.put("eligibleApps", eligible);
                } catch (Exception invalidCatalog) { /* catalog() reports refusal independently */ }
            } else {
                recordInstalled(installed, "network.itonami.yotei");
                // codex:awai-app-android-pkg-wamei: Yotei's new application ID (handover from network.itonami.yotei).
                recordInstalled(installed, "network.awai.yotei");
            }
            String storage = storageKind();
            device.put("storageKind", storage);
            o.put("temporaryStorage", "temporary".equals(storage));
            // AWAI-4358 D40: Android "Bold text" (Configuration.fontWeightAdjustment, +300) did not reach the page.
            {int fwa=getResources().getConfiguration().fontWeightAdjustment;o.put("fontWeightAdjustment",fwa==Configuration.FONT_WEIGHT_ADJUSTMENT_UNDEFINED?0:fwa);}
            device.put("motionReduced",Settings.Global.getFloat(getContentResolver(),Settings.Global.ANIMATOR_DURATION_SCALE,1f)==0f || getSystemService(PowerManager.class).isPowerSaveMode());
            device.put("is24Hour",android.text.format.DateFormat.is24HourFormat(HostActivity.this)); // AWAI-4358 D24
            o.put("installed",installed);RoleManager roles=getSystemService(RoleManager.class);device.put("isDefaultHome",roles!=null&&roles.isRoleHeld(RoleManager.ROLE_HOME));
            for(java.util.Map.Entry<String,Object> f:HomeObjects.deviceWire(HomeObjects.device(device)).entrySet())o.put(f.getKey(),f.getValue());
            JSONArray agenda=new JSONArray();if("home".equals(mode())){
                // The new ID first; the retired ID while its final handover build is still installed.
                for(String authority:new String[]{"network.awai.yotei.agenda","network.itonami.yotei.agenda"}){try(Cursor c=getContentResolver().query(Uri.parse("content://"+authority+"/events"),null,null,null,null)){if(c!=null&&c.moveToFirst()){agenda=typedAgenda(new JSONArray(c.getString(0)));break;}}catch(Exception absent){}}}
            if("home".equals(mode()))o.put("dock",DockApps.shown(HostActivity.this));o.put("agenda",agenda);o.put("catalogOnline","store".equals(mode())&&Catalog.hasOnline(HostActivity.this));String msg=getSharedPreferences("host",0).getString("message","");o.put("message",msg);getSharedPreferences("host",0).edit().remove("message").apply();return o.toString();
        }catch(Exception e){return "{\"mode\":\""+mode()+"\",\"platform\":\"android\",\"runtime\":\"android\",\"apps\":[],\"installed\":{},\"agenda\":[]}";}}
        /** The key list this Store uses, for the page's own catalog check (AWAI-3775). */
        @JavascriptInterface public String keyList(){if(!"store".equals(mode()))return "{}";try{KeyList k=StoreTrust.load(HostActivity.this);
            java.util.Base64.Encoder b=java.util.Base64.getEncoder();
            return new JSONObject().put("root",b.encodeToString(Integrity.read(getAssets().open("store-root.der"),4096))).put("raw",b.encodeToString(k.raw())).put("signature",b.encodeToString(k.signature())).toString();
        }catch(Exception unavailable){return "{}";}}
        @JavascriptInterface public String catalog(){try{return "store".equals(mode())?trustedCatalog().json():"{\"apps\":[]}";}catch(Exception invalid){return "{}";}}
        @JavascriptInterface public void launch(String id){runOnUiThread(()->launchPackage(id));}
        @JavascriptInterface public void openStore(){runOnUiThread(()->launchPackage("network.awai.store"));}
        @JavascriptInterface public void openAppearance(){if(!"home".equals(mode()))return;runOnUiThread(()->{Intent i=new Intent();i.setClassName(getPackageName(),"network.awai.home.AppearanceActivity");startActivity(i);});}
        @JavascriptInterface public void openSettings(){runOnUiThread(()->startActivity(new Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)));}
        @JavascriptInterface public void launchCategory(String category){runOnUiThread(()->{
            Intent q=DockApps.intent(category);
            try{if(q==null)throw new SecurityException();ResolveInfo r=getPackageManager().resolveActivity(q,PackageManager.MATCH_DEFAULT_ONLY);if(r==null)throw new SecurityException();launchPackage(r.activityInfo.packageName);}catch(Exception unavailable){message(Strings.get(HostActivity.this, "awai_category_app_not_found"));}
        });}
        @JavascriptInterface public void chooseHome(){if(!"home".equals(mode()))return;runOnUiThread(()->{RoleManager rm=getSystemService(RoleManager.class);if(rm!=null&&rm.isRoleAvailable(RoleManager.ROLE_HOME)&&!rm.isRoleHeld(RoleManager.ROLE_HOME))startActivityForResult(rm.createRequestRoleIntent(RoleManager.ROLE_HOME),10);});}
        /** Why downloads are or are not possible, for the message the Store shows (AWAI-4156). */
        @JavascriptInterface public String onlineState(){return "store".equals(mode())?onlineState:OnlinePins.OFFLINE;}
        @JavascriptInterface public String admitOnlineCatalog(String raw,String signature){
            if(!"store".equals(mode())||onlineUrls.isEmpty()||raw==null||raw.length()>OnlinePins.MAX_CATALOG_BYTES||signature==null||signature.length()>OnlinePins.MAX_CATALOG_SIGNATURE_CHARS)return refusedCatalog("input");
            try{
                KeyList key=StoreTrust.load(HostActivity.this);
                JSONObject candidate=Catalog.verifyOnlineMetadata(HostActivity.this, raw.getBytes(StandardCharsets.UTF_8),
                        android.util.Base64.decode(signature,android.util.Base64.DEFAULT),key,System.currentTimeMillis()/1000);
                // Any number of admitted apps (AWAI-3729). Transport stays limited to the pinned URLs: an app listed
                // without a pin is shown but cannot be fetched. Offline-only previews are refused here, not later.
                Catalog.checkOnline(candidate);
                long floor=Catalog.revisionFloor(HostActivity.this,true);long revision=candidate.getLong("revision");
                if(revision<floor)throw new SecurityException("catalog-rollback");
                OnlinePins pins;
                try(InputStream pinsStream=getAssets().open("online-pins.json")){
                    pins=OnlinePins.parse(new String(Integrity.read(pinsStream,OnlinePins.MAX_BYTES),StandardCharsets.UTF_8),id->{Catalog.assetFor(id);Catalog.onlineFileFor(id);});
                }
                // The exact release envelope is digest-pinned by the browser; host independently pins APK bytes and metadata signer.
                // Pin-driven lookup across admitted apps: catalog order never grants admission.
                // Every pinned app must be listed with exactly the pinned android artifact digest.
                JSONArray listed=candidate.getJSONArray("apps");
                for(Map.Entry<String,OnlinePins.Pin> entry:pins.apks.entrySet()){String id=entry.getKey();String digest=null;
                    for(int j=0;j<listed.length();j++)if(id.equals(listed.getJSONObject(j).getString("id"))){JSONArray entries=listed.getJSONObject(j).getJSONArray("artifacts");
                        for(int i=0;i<entries.length();i++)if("android".equals(entries.getJSONObject(i).getString("platform")))digest=entries.getJSONObject(i).getString("sha256");}
                    if(digest==null||!digest.equals(entry.getValue().sha256))throw new SecurityException("unpinned-artifact");}
                return Catalog.saveOnline(HostActivity.this,raw,signature,revision)?"ok":refusedCatalog("catalog-store");
            }catch(Exception invalid){return refusedCatalog(invalid instanceof SecurityException&&invalid.getMessage()!=null&&invalid.getMessage().matches("[a-z0-9-]{1,40}")?invalid.getMessage():invalid.getClass().getSimpleName());}
        }
        @JavascriptInterface public boolean hasOnlineApk(String id){if(!"store".equals(mode()))return false;try{Catalog c=trustedCatalog();requireInstallEligibility(c,id);if(!c.isOnlineDelivery(id))return false;verifyStaged(c,id);return true;}catch(Exception absent){return false;}}
        /** Permission difference between the installed app and its verified catalog APK. known=false when either side is unavailable. */
        @JavascriptInterface public String permissionChanges(String id){
            if(!"store".equals(mode()))return "{\"known\":false}";
            File file=null;
            try{Catalog c=trustedCatalog();requireInstallEligibility(c,id);PackageInfo installed=getPackageManager().getPackageInfo(id,PackageManager.GET_PERMISSIONS);
                file=c.verifiedApkFile(HostActivity.this,id);
                PackageInfo candidate=getPackageManager().getPackageArchiveInfo(file.getAbsolutePath(),PackageManager.GET_PERMISSIONS);
                if(candidate==null)return "{\"known\":false}";
                JSONObject o=new JSONObject();o.put("known",true);o.put("versionCode",candidate.getLongVersionCode());
                o.put("added",new JSONArray(UpdatePolicy.addedPermissions(requested(installed),requested(candidate))));return o.toString();
            }catch(Exception unknown){return "{\"known\":false}";}
            finally{if(file!=null&&!file.delete())file.deleteOnExit();}
        }
        @JavascriptInterface public String stageOnlineApk(String id,String encoded){
            int budget;try{budget=Catalog.maxApkBytes(id);}catch(SecurityException unadmitted){return "refused";}
            if(!"store".equals(mode())||encoded==null||encoded.length()>(long)budget*4/3+64)return "refused";
            File temporary=null;
            try{Catalog c=trustedCatalog();requireInstallEligibility(c,id);if(!c.isOnlineDelivery(id))throw new SecurityException();JSONObject a=c.artifact(id);
                byte[] bytes=android.util.Base64.decode(encoded,android.util.Base64.DEFAULT);
                if(bytes.length>budget||bytes.length!=a.getLong("bytes")||!Integrity.sha256(bytes).equals(a.getString("sha256")))throw new SecurityException();
                temporary=File.createTempFile("online-", ".apk",getFilesDir());try(FileOutputStream output=new FileOutputStream(temporary)){output.write(bytes);output.getFD().sync();}
                Integrity.stage(temporary,new File(getFilesDir(),Catalog.onlineFileFor(id)),()->verifyStaged(c,id));return "ok";
            }catch(Exception invalid){if(temporary!=null)temporary.delete();return "refused";}
        }
        // AWAI-3661: standing update approval. The page may read it, narrow it (stop, exclude) or ask
        // the host to show its native confirmation. Only a press in that native dialog turns it on or
        // widens it; no bridge method writes an approval directly.
        @JavascriptInterface public String autoUpdateState(){
            if(!"store".equals(mode()))return "{}";
            try{UpdatePolicy.Approval a=loadApproval();long now=System.currentTimeMillis()/1000;JSONObject o=new JSONObject();
                o.put("supported",AutoUpdater.supported(HostActivity.this));
                o.put("enabled",a.enabled);o.put("active",a.enabled&&a.grantedAt<=now&&a.expiresAt>now);
                o.put("expiresAt",a.expiresAt);o.put("unmeteredOnly",a.unmeteredOnly);o.put("excluded",new JSONArray(a.excludedApps));
                o.put("developmentKey",true);
                android.app.job.JobScheduler js=getSystemService(android.app.job.JobScheduler.class);
                o.put("running",js!=null&&js.getPendingJob(AutoUpdater.JOB_ID)!=null);
                o.put("log",new JSONArray(AutoUpdater.logJson(HostActivity.this)));return o.toString();
            }catch(Exception e){return "{}";}
        }
        @JavascriptInterface public void requestAutoUpdate(boolean unmeteredOnly){if(!"store".equals(mode()))return;runOnUiThread(()->confirmAutoUpdate(unmeteredOnly));}
        @JavascriptInterface public void revokeAutoUpdate(){if(!"store".equals(mode()))return;
            if(!changeAutoUpdateApproval(UpdateApprovalRecord::revoke))return;
            AutoUpdater.sync(HostActivity.this);message(Strings.get(HostActivity.this, "store_autoupdate_revoked"));}
        @JavascriptInterface public void excludeFromAutoUpdate(String id){if(!"store".equals(mode()))return;
            try{Catalog.assetFor(id);}catch(SecurityException unknown){return;}
            if(changeAutoUpdateApproval(a->UpdateApprovalRecord.exclude(a,id)))
                message(Strings.get(HostActivity.this, "store_autoupdate_excluded"));}
        @JavascriptInterface public void requestAutoUpdateFor(String id){if(!"store".equals(mode()))return;runOnUiThread(()->confirmAutoUpdateFor(id));}
        @JavascriptInterface public String productRepository(String id) {
            return "store".equals(mode()) ? productRepositoryUrl(id) : "";
        }
        @JavascriptInterface public void refreshProductCatalog() {
            if ("store".equals(mode())) runOnUiThread(() -> confirmProductCatalogRefresh());
        }
        @JavascriptInterface public void prepareInstall(String id){if(!"store".equals(mode()))return;runOnUiThread(()->confirmInstall(id));}
        @JavascriptInterface public void persistEvents(String json){if(!"yotei".equals(mode())||json==null||json.length()>131072)return;
            // codex:awaios-polyglot-osdk: each event must also make a HomeAgendaEvent (HomeObjects.persistedEvent).
            try{JSONArray events=new JSONArray(json);if(events.length()>200)return;for(int i=0;i<events.length();i++){JSONObject e=events.getJSONObject(i);if(HomeObjects.persistedEvent(e.getString("id"),e.getString("title"),e.getLong("at"))==null)return;}
                getSharedPreferences("agenda",0).edit().putString("events",events.toString()).apply();getContentResolver().notifyChange(Uri.parse("content://network.itonami.yotei.agenda/events"),null);
            }catch(JSONException invalid){} }
    }
    /**
     * The agenda Yotei shares, as the generated HomeAgendaEvent objects on the wire (id, title, ISO-8601 at): an entry
     * without a valid time or id is left out, as Home's engine.ts would drop it.
     */
    static JSONArray typedAgenda(JSONArray raw) throws JSONException {
        java.util.List<Object> entries=new java.util.ArrayList<>();
        for(int i=0;i<raw.length();i++){
            JSONObject e=raw.optJSONObject(i);
            java.util.Map<String,Object> m=null;
            if(e!=null){m=new java.util.HashMap<>();for(String k:new String[]{"id","title","at"}){Object v=e.opt(k);if(v!=null&&v!=JSONObject.NULL)m.put(k,v);}}
            entries.add(m);
        }
        JSONArray out=new JSONArray();
        for(java.util.Map<String,Object> w:HomeObjects.agendaWire(entries))out.put(new JSONObject(w));
        return out;
    }
    /** "refused:<code>" for the page, and one log line, so a refusal is never silent. The code names a check, never data. */
    private static String refusedCatalog(String code){android.util.Log.w("AwaiStore","online catalog refused: "+code);return "refused:"+code;}
    private static Set<String> requested(PackageInfo p){return p.requestedPermissions==null?new HashSet<String>():new HashSet<>(Arrays.asList(p.requestedPermissions));}
    private void verifyStaged(Catalog catalog, String id) throws Exception {
        File file = catalog.verifiedApkFile(this, id);
        if (!file.delete()) file.deleteOnExit();
    }
    private UpdatePolicy.Approval loadApproval(){return AutoUpdater.approval(this);}
    private boolean changeAutoUpdateApproval(java.util.function.UnaryOperator<UpdatePolicy.Approval> change){
        if(AutoUpdater.changeApproval(this,change))return true;
        message(Strings.get(this, "store_msg_auto_update_save_failed"));
        return false;
    }
    /** Native, outside page control. Allow is armed after 600 ms, as in the consent dialog. */
    private void confirmNative(String title,String body,String allow,Runnable onAllow){
        AlertDialog d=new AlertDialog.Builder(this).setTitle(title).setMessage(body)
            .setPositiveButton(allow,(x,w)->onAllow.run()).setNegativeButton(Strings.get(this, "store_not_now"),null).create();
        d.setOnShowListener(v->{Button b=d.getButton(AlertDialog.BUTTON_POSITIVE);b.setFilterTouchesWhenObscured(true);b.setEnabled(false);b.postDelayed(()->b.setEnabled(true),600);});
        d.show();
    }
    private void confirmAutoUpdate(boolean unmeteredOnly){
        if(!AutoUpdater.supported(this))return;
        long now=System.currentTimeMillis()/1000;
        LatestPointer.Feed feed=LatestPointer.Feed.forPackage(getPackageName());
        String until=java.text.DateFormat.getDateInstance(java.text.DateFormat.LONG,Strings.locale(this)).format(new Date((now+UpdatePolicy.MAX_APPROVAL_SECONDS)*1000));
        String network=Strings.get(this, unmeteredOnly ? "store_autoupdate_net_unmetered" : "store_autoupdate_net_any");
        String body=Strings.get(this, "store_autoupdate_confirm_body", network, until,
            Strings.get(this, feed==LatestPointer.Feed.CLOSED_QA ? "store_autoupdate_source_qa" : "store_autoupdate_source_public", feed.host));
        confirmNative(Strings.get(this, "store_autoupdate_confirm_title"),body,Strings.get(this, "store_autoupdate_confirm_allow"),()->{
            if(!changeAutoUpdateApproval(a->UpdateApprovalRecord.grant(System.currentTimeMillis()/1000,unmeteredOnly,a.excludedApps)))return;
            AutoUpdater.sync(this);
            if(checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED)
                requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS},11);
            message(Strings.get(this, "store_autoupdate_enabled"));
        });
    }
    private void confirmAutoUpdateFor(String id){
        String name=id;
        try{name=trustedCatalog().app(id).getString("name");}catch(Exception unknown){return;}
        UpdatePolicy.Approval a=loadApproval();if(!a.enabled||!a.excludedApps.contains(id))return;
        confirmNative(Strings.get(this, "store_autoupdate_include_title", name),
            Strings.get(this, "store_autoupdate_include_body", name),
            Strings.get(this, "store_autoupdate_include_allow"),()->{
            if(changeAutoUpdateApproval(current->UpdateApprovalRecord.include(current,id)))
                message(Strings.get(this, "store_autoupdate_included"));
        });
    }
    private void confirmInstall(String id){
        if(installing)return;
        try{Catalog catalog=trustedCatalog();JSONObject app=catalog.app(id),a=catalog.artifact(id);
            requireInstallEligibility(catalog, id);
            boolean onlineDelivery=catalog.isOnlineDelivery(id);
            if(!getPackageManager().canRequestPackageInstalls()){
                new AlertDialog.Builder(this).setTitle(Strings.get(this, "store_install_permission_title"))
                    .setMessage(Strings.get(this, "store_install_permission_body"))
                    .setPositiveButton(Strings.get(this, "store_open_android_settings"),(d,w)->startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+getPackageName()))))
                    .setNegativeButton(Strings.get(this, "store_dont_install_now"),null).show();return;
            }
            String previous = null;
            try { previous = getPackageManager().getPackageInfo(id, 0).versionName; }
            catch (PackageManager.NameNotFoundException absent) { /* fresh install */ }
            if (confirmProductInstall(catalog, id, previous != null)) return;
            boolean updating = previous != null;
            String versionText = (previous == null ? "" : previous + " → ") + app.getString("versionName");
            String sourceText = Strings.get(this, onlineDelivery ? "store_source_online_cache" : "store_source_bundled");
            String onlineSuffix = onlineDelivery ? Strings.get(this, "store_send_online_suffix") : "";
            String torihikiNote = "network.itonami.torihiki".equals(id) ? Strings.get(this, "store_confirm_torihiki_note") : "";
            String body = Strings.get(this, "store_confirm_install_body",
                app.getString("publisher"), versionText, sourceText, onlineSuffix, torihikiNote, a.getString("sha256"));
            new AlertDialog.Builder(this)
                .setTitle(Strings.get(this, updating ? "store_confirm_update_title" : "store_confirm_install_title", app.getString("name")))
                .setMessage(body)
                .setPositiveButton(Strings.get(this, updating ? "store_confirm_update_proceed" : "store_confirm_install_proceed"),(d,w)->install(id))
                .setNegativeButton(Strings.get(this, "store_dont_install_now"),null).show();
        }catch(Exception invalid){message(installRefusal(invalid));}
    }
    protected String productRepositoryUrl(String id) { return ""; }
    protected void confirmProductCatalogRefresh() {}

    protected boolean confirmProductInstall(Catalog catalog, String id, boolean installed) throws Exception {
        return false;
    }

    protected final void commitConfirmedApk(Catalog catalog, String id, File verified) throws Exception {
        requireInstallEligibility(catalog, id);
        PackageInstaller installer = getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(id);
        params.setSize(verified.length());
        params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
        int sessionId = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(sessionId)) {
            try (InputStream input = new FileInputStream(verified); OutputStream output = session.openWrite("base.apk", 0, verified.length())) {
                byte[] buffer = new byte[65536];
                for (int n; (n = input.read(buffer)) != -1;) output.write(buffer, 0, n);
                session.fsync(output);
            }
            getSharedPreferences("host", 0).edit().putInt("install-session", sessionId)
                    .putString("install-digest", catalog.artifact(id).getString("sha256")).apply();
            AutoInstall.rememberPending(this, sessionId, catalog.app(id), verified);
            Intent callback = new Intent(this, InstallReceiver.class).setAction(getPackageName() + ".INSTALL_RESULT").putExtra("package", id);
            PendingIntent status = PendingIntent.getBroadcast(this, sessionId, callback,
                    PendingIntent.FLAG_MUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            session.commit(status.getIntentSender());
        } catch (Exception failure) {
            installer.abandonSession(sessionId);
            throw failure;
        }
        message(Strings.get(this, "store_wait_android_install"));
    }

    private void install(String id) {
        installing = true;
        new Thread(() -> {
            File verified = null;
            try {
                Catalog catalog = trustedCatalog();
                verified = catalog.verifiedApkFile(this, id);
                commitConfirmedApk(catalog, id, verified);
            } catch (Exception invalid) {
                message(Strings.get(this, "store_file_verify_failed"));
            } finally {
                if (verified != null && !verified.delete()) verified.deleteOnExit();
                installing = false;
            }
        }, "awai-install").start();
    }
}
