package network.awai.hataraku;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.hardware.biometrics.BiometricManager.Authenticators;
import android.hardware.biometrics.BiometricPrompt;
import android.net.Uri;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.text.format.Formatter;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.IOException;
import java.io.InputStream;
import java.security.GeneralSecurityException;
import java.text.DateFormat;
import java.text.NumberFormat;
import java.util.Date;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import network.awai.hataraku.core.Consent;
import network.awai.hataraku.core.Json;
import network.awai.hataraku.core.Records;
import network.awai.hataraku.core.Show;

/**
 * The one screen: what lending means and the choice, and afterwards what runs. It is drawn as `design/draw.mts` draws it.
 * What it says for which state is decided in {@link Show}; here is only how that looks and what a press does.
 */
public final class MainActivity extends Activity {
    private static final int PICK = 1, NETWORK = 2;
    private static final Typeface BOLD = Typeface.create(Typeface.SANS_SERIF, 600, false);
    private interface Work { void run() throws Exception; }

    /** Everything that touches the disk or the key store happens here, never on the thread that draws. */
    private ScheduledExecutorService back;
    private volatile Machine machine;
    private Map<String, Object> state;
    private String drawn;
    private boolean look, night, busy;
    /** The page about the other computers of the network is open, and their key once the lock was opened for it. */
    private boolean net, plain;
    private String key;
    /** Taken when the person pressed, before Android asks about the local network. */
    private int netPressed;
    /** Texts for the last press that did not work; 0 for none. */
    private int trouble, troubleBody;
    private LinearLayout main, foot;
    private View edge;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        // The key would stand in the picture that Android keeps for the list of recent apps.
        setRecentsScreenshotEnabled(false);
        if (b != null) { look = b.getBoolean("look"); net = b.getBoolean("net"); plain = b.getBoolean("plain"); netPressed = b.getInt("netPressed"); night = b.getBoolean("night"); }
        LinearLayout root = column(0), head = row(16);
        root.setBackgroundColor(getColor(R.color.background));
        TextView name = text(getString(R.string.app_name), 20, R.color.text, true);
        name.setAccessibilityHeading(true);
        head.setPadding(dp(wide() ? 32 : 16), dp(16), dp(wide() ? 32 : 16), dp(16));
        head.addView(name);
        add(head, text(getString(R.string.app_what), 14, R.color.muted, false), 8);
        add(head, chip("warn", getString(R.string.test_only)), 16);
        main = new Column(this);
        main.setOrientation(LinearLayout.VERTICAL);
        main.setPadding(dp(wide() ? 32 : 16), dp(16), dp(wide() ? 32 : 16), dp(24));
        ScrollView scroll = new ScrollView(this);
        // The arrow keys move it. Android would tint the whole page while they do.
        scroll.setDefaultFocusHighlightEnabled(false);
        scroll.addView(main, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER_HORIZONTAL));
        foot = wide() ? row(16) : column(8);
        foot.setGravity(Gravity.CENTER);
        foot.setPadding(dp(16), dp(12), dp(16), dp(12));
        edge = new View(this);
        edge.setBackgroundColor(getColor(R.color.border));
        root.addView(head);
        root.addView(scroll, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        root.addView(edge, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)));
        root.addView(foot, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.setOnApplyWindowInsetsListener((v, i) -> { android.graphics.Insets s = i.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout()); v.setPadding(s.left, s.top, s.right, s.bottom); return WindowInsets.CONSUMED; });
        main.addView(text(getString(R.string.s_starting), 16, R.color.muted, false));
        shut();
        setContentView(root);
    }
    @Override protected void onSaveInstanceState(Bundle b) { super.onSaveInstanceState(b); b.putBoolean("look", look); b.putBoolean("net", net); b.putBoolean("plain", plain); b.putInt("netPressed", netPressed); b.putBoolean("night", night); }
    @Override protected void onStart() {
        super.onStart();
        back = Executors.newSingleThreadScheduledExecutor();
        back.scheduleWithFixedDelay(this::read, 0, 1, TimeUnit.SECONDS);
        // The computer was not started since the app came, or the system ended it.
        back.execute(() -> { Machine m = machine; if (m != null && m.wanted()) runOnUiThread(() -> { if (back != null) ServerService.start(this); }); });
    }
    @Override protected void onStop() { back.shutdown(); back = null; key = null; super.onStop(); }

    private void read() {
        try {
            if (machine == null) machine = Machine.of(this);
            Map<String, Object> r = machine.report();
            r.put("no", machine.againstLending());
            runOnUiThread(() -> { state = r; draw(); });
        } catch (IOException | RuntimeException e) { Log.w("hataraku", "the screen could not read the state", e); }
    }
    /** Does what a press asks for, and shows at once what came of it. One at a time: a second press starts nothing twice. */
    private void act(Work w) {
        if (back == null || busy) return;
        busy = true; trouble = 0;
        back.execute(() -> { attempt(w, () -> busy = false); read(); });
    }
    /** What stops or refuses waits for nothing, not even for another press that is worked on. */
    private void atOnce(Work w) { trouble = 0; new Thread(() -> { attempt(w, () -> { }); read(); }, "stop").start(); }
    private void attempt(Work w, Runnable done) {
        int title = 0, body = 0;
        try { w.run(); if (machine.wanted()) runOnUiThread(() -> { if (back != null) ServerService.start(this); }); }
        catch (Exception e) {
            Log.w("hataraku", "a press did not work", e);
            boolean gone = e instanceof KeyPermanentlyInvalidatedException || e instanceof GeneralSecurityException && "no-owner-key".equals(e.getMessage());
            // When a stop came in between, the person sees what they pressed last.
            if ("no-network-key".equals(e.getMessage())) title = R.string.net_no_key;
            else if (!Machine.stopped(e)) { title = gone ? R.string.p_owner_gone : R.string.p_failed; body = gone ? R.string.p_owner_gone_body : R.string.p_failed_body; }
        }
        int t = title, u = body;
        runOnUiThread(() -> { done.run(); trouble = t; troubleBody = u; });
    }
    /** Asks for the screen lock. The owner's key works only right after it, so this is the lock itself and not only a picture of it. */
    private void present(int title, int notDone, Work then) {
        new BiometricPrompt.Builder(this).setTitle(getString(title)).setAllowedAuthenticators(Authenticators.BIOMETRIC_STRONG | Authenticators.DEVICE_CREDENTIAL).build()
            .authenticate(new CancellationSignal(), getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult r) { act(then); }
                @Override public void onAuthenticationError(int code, CharSequence why) { trouble = notDone; troubleBody = 0; draw(); }
            });
    }

    /** The notification has the button that stops everything, and says when the agreement ends. Android shows it only when the person allows it. */
    private void allowNotices() { if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, 0); }

    // ---------------------------------------------------------------- what is on the page

    private void draw() {
        Map<String, Object> lend = Json.map(state.get("lending"));
        boolean canLend = lend.get("problem") == null && Boolean.TRUE.equals(state.get("server"));
        boolean agreement = canLend && (look || !Boolean.TRUE.equals(state.get("asked")) && "new".equals(Json.str(lend, "run")));
        // Drawing again takes the place of the reader away, so it happens only when something else is to be read.
        String now = Json.text(Json.of("s", agreement ? Json.of("no", state.get("no"), "m", state.get("model"), "o", ownRuns(), "u", state.get("unsaved"), "d", date(ends())) : state, "a", agreement, "net", net, "plain", plain, "key", key, "n", night, "t", (long) trouble));
        if (now.equals(drawn)) return;
        drawn = now;
        View had = getCurrentFocus();
        int focus = had == null ? View.NO_ID : had.getId();
        main.removeAllViews(); foot.removeAllViews();
        if (trouble != 0) banner("warn", getString(trouble), troubleBody == 0 ? null : getString(troubleBody), 0, null);
        if (agreement) agreement(); else if (net && Show.network(state) == null) others(); else running(Show.of(state, System.currentTimeMillis() / 1000), lend);
        shut();
        View again = focus == View.NO_ID ? null : getWindow().getDecorView().findViewById(focus);
        if (again != null) again.requestFocus();
    }

    /** What it means to let other computers in. For the way that is not encrypted that stands right above the buttons. */
    private void others() {
        heading(main, getString(R.string.net_title), 24, 0);
        add(main, text(getString(R.string.net_lead), 16, R.color.text, false), 8);
        LinearLayout table = column(0);
        if (!plain) fact(table, R.string.net_how, getString(R.string.net_how_v), null);
        fact(table, R.string.net_key, getString(R.string.net_key_v), null);
        fact(table, R.string.net_far, getString(R.string.net_far_v), null);
        fact(table, R.string.net_limit, getString(R.string.net_limit_v), null);
        fact(table, R.string.net_fixed, getString(plain ? R.string.net_fixed_plain_v : R.string.net_fixed_v), null);
        fact(table, R.string.t_stop, getString(R.string.net_stop_v), null);
        add(main, table, 16);
        if (plain) {
            View gap = new View(this);
            main.addView(gap, new LinearLayout.LayoutParams(0, dp(16)));
            banner("warn", getString(R.string.net_plain), getString(R.string.net_plain_body), 0, null);
        } else add(main, button(R.string.net_plain_look, "text", () -> { plain = true; draw(); }), 8);
        foot.addView(text(getString(R.string.net_pin), 14, R.color.muted, false));
        add(foot, button(R.string.net_no, "tonal", () -> { if (plain) plain = false; else net = false; draw(); }), 16);
        add(foot, button(R.string.net_yes, "primary", () -> {
            netPressed = machine.networkPressed();
            if (checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED) letIn(plain, netPressed); else requestPermissions(new String[] {Manifest.permission.ACCESS_LOCAL_NETWORK}, NETWORK);
        }), 16);
    }
    private void letIn(boolean plain, int pressed) { present(R.string.net_pin_title, R.string.p_not_confirmed, () -> { machine.openNetwork(plain, pressed); showKey(); }); }
    private void showKey() throws IOException { String k = machine.networkKey(); runOnUiThread(() -> { net = plain = false; key = k; }); if (k == null) throw new IllegalStateException("no-network-key"); }
    @Override public void onRequestPermissionsResult(int request, String[] asked, int[] given) {
        super.onRequestPermissionsResult(request, asked, given);
        if (request == NETWORK && given.length > 0 && given[0] == PackageManager.PERMISSION_GRANTED) letIn(plain, netPressed);
    }
    /** The open door: address, key and the two ways to end what was given out. */
    private View open(Show.Part p) {
        LinearLayout c = card();
        part(c, R.string.net_title, p);
        Map<String, Object> way = Json.map(state.get("network"));
        String at = Json.str(way, "at");
        boolean open = Boolean.TRUE.equals(way.get("plain"));
        if (at != null) { TextView t = text(at + "/v1", 16, R.color.text, false); t.setTextIsSelectable(true); add(c, t, 8); }
        if (key != null) { TextView t = text(key, 20, R.color.text, true); t.setTypeface(Typeface.MONOSPACE); t.setTextIsSelectable(true); add(c, text(getString(R.string.net_key), 14, R.color.muted, false), 8); add(c, t, 4); }
        add(c, text(getString(open ? R.string.net_plain : R.string.net_secure) + "\n" + getString(open ? R.string.net_plain_body : R.string.net_secure_body), 14, open ? R.color.warning : R.color.muted, false), 8);
        Button renew = button(R.string.net_renew, "text", () -> letIn(open, machine.networkPressed())), close = button(R.string.net_close, "tonal", () -> { key = null; atOnce(() -> machine.closeNetwork()); });
        if (key != null) actions(c, close, renew); else actions(c, close, button(R.string.net_show, "text", () -> present(R.string.net_show_title, R.string.p_not_confirmed, this::showKey)), renew);
        return c;
    }

    /** Without a button at the bottom there is no line and no empty band either. */
    private void shut() { int v = foot.getChildCount() == 0 ? View.GONE : View.VISIBLE; foot.setVisibility(v); edge.setVisibility(v); }

    /** An agreement signed now ends then. */
    private static long ends() { return System.currentTimeMillis() / 1000 + Consent.MAX_SEC; }
    private void agreement() {
        List<?> no = (List<?>) state.get("no");
        if (Boolean.TRUE.equals(state.get("unsaved"))) banner("warn", getString(R.string.p_unsaved), getString(R.string.p_unsaved_body), 0, null);
        if (no.contains("no-screen-lock")) banner("warn", getString(R.string.lock_title), getString(R.string.lock_body), R.string.lock_open, () -> startActivity(new Intent(Settings.ACTION_SECURITY_SETTINGS)));
        modelBanner(no.contains("no-model-file") ? "p_no_model" : no.contains("wrong-model-file") ? "p_wrong_model" : null);
        heading(main, getString(R.string.ask_title), 24, 0);
        add(main, text((ownRuns() ? getString(R.string.ask_first) + "\n" : "") + getString(R.string.ask_lead), 16, R.color.text, false), 8);
        LinearLayout points = wide() ? row(16) : column(8);
        for (int t : new int[] {R.string.ask_point_idle, R.string.ask_point_stop, R.string.ask_point_income}) {
            TextView p = text(getString(t), 20, R.color.text, true);
            p.setPadding(dp(16), dp(12), dp(16), dp(12));
            p.setBackground(box(R.color.surface, 0, 12));
            share(points, p, 1);
        }
        add(main, points, 16);
        Map<String, Object> m = machine.modelEntry();
        // What stands on the page is what is signed, also when it changes while the owner types the PIN.
        String shown = Json.str(m, "id");
        long until = ends();
        LinearLayout table = column(0);
        if (m != null) fact(table, R.string.t_runs, getString(R.string.t_runs_v, Json.str(m, "label"), Formatter.formatShortFileSize(this, Json.num(m, "bytes", 0))), null);
        fact(table, R.string.t_when, getString(R.string.t_when_v, date(until)), hours());
        fact(table, R.string.t_turn, getString(R.string.t_turn_v), null);
        fact(table, R.string.t_stop, getString(R.string.t_stop_v), null);
        fact(table, R.string.t_power, machine.here.watt == null ? getString(R.string.t_power_unknown) : getString(R.string.t_power_v, machine.here.watt), null);
        fact(table, R.string.t_whom, getString(R.string.t_whom_v), null);
        fact(table, R.string.t_text, getString(R.string.t_text_v), null);
        fact(table, R.string.t_read, getString(R.string.t_read_v), null);
        fact(table, R.string.t_earn, getString(R.string.t_earn_v, Records.FEE_PERCENT), null);
        fact(table, R.string.t_wallet, getString(R.string.t_wallet_v), null);
        String relay = Uri.parse(machine.origin).getHost();
        fact(table, R.string.t_sent, "127.0.0.1".equals(relay) ? getString(R.string.t_sent_test_v) : getString(R.string.t_sent_v, relay), null);
        add(main, table, 16);
        foot.addView(text(getString(R.string.ask_pin), 14, R.color.muted, false));
        add(foot, button(R.string.ask_no, "tonal", () -> { look = false; atOnce(() -> machine.decline()); allowNotices(); }), 16);
        Button yes = button(R.string.ask_yes, "primary", () -> {
            int pressed = machine.lendPressed();
            Map<String, Object> hours = night ? Machine.night() : null;
            present(R.string.ask_pin_title, notDone(), () -> { machine.agree(hours, shown, until, pressed); runOnUiThread(() -> { look = false; allowNotices(); }); });
        });
        yes.setEnabled(no.isEmpty());
        yes.setAlpha(no.isEmpty() ? 1 : 0.4f);
        add(foot, yes, 16);
    }
    /** When the lock was not opened. An agreement that is there goes on. */
    private int notDone() { return "on".equals(Json.str(Json.map(state.get("lending")), "run")) ? R.string.p_not_confirmed : R.string.ask_not_done; }
    /** The page says that own use is running only while it is. */
    private boolean ownRuns() { Show.Part own = Show.of(state, System.currentTimeMillis() / 1000).own(); return own != null && "good".equals(own.tone()); }
    private View hours() {
        RadioGroup g = new RadioGroup(this);
        g.setOrientation(wide() ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        for (int t : new int[] {R.string.t_when_always, R.string.t_when_night}) {
            RadioButton b = new RadioButton(this);
            b.setId(t); b.setText(t); b.setTextSize(16); b.setTextColor(getColor(R.color.text)); b.setMinHeight(dp(48)); b.setPadding(dp(8), 0, dp(24), 0);
            b.setButtonTintList(new ColorStateList(new int[][] {{android.R.attr.state_checked}, {}}, new int[] {getColor(R.color.primary), getColor(R.color.muted)}));
            g.addView(b);
        }
        g.check(night ? R.string.t_when_night : R.string.t_when_always);
        g.setOnCheckedChangeListener((v, id) -> night = id == R.string.t_when_night);
        return g;
    }

    private void running(Show.Page p, Map<String, Object> lend) {
        Map<String, Object> own = Json.map(state.get("own")), model = machine.modelEntry(), account = Json.map(lend.get("account"));
        long until = Json.num(lend, "until", -1);
        boolean mine = p.own() != null && !p.own().act().equals("start"), agreed = p.lend() != null && until > 0;
        for (Show.Banner b : p.banners()) {
            if ("model".equals(b.act())) { modelBanner(b.title()); continue; }
            String title = b.title().equals("p_soon") ? getString(R.string.p_soon, date(until)) : say(b.title());
            banner(b.tone(), title, b.body() == null ? null : say(b.body()), "agree".equals(b.act()) ? R.string.p_soon_again : 0, () -> { look = true; draw(); });
        }
        if (p.own() == null) return;
        LinearLayout two = wide() ? row(16) : column(16), a = card(), b = card();
        part(a, R.string.s_own, p.own());
        if (own.get("door") != null) { TextView at = text("http://127.0.0.1:" + own.get("door") + "/v1", 16, R.color.text, false); at.setTextIsSelectable(true); add(a, at, 8); }
        Map<String, Object> engine = Json.map(own.get("engine"));
        if (mine && model != null) add(a, text(getString(R.string.d_model, Json.str(model, "label")) + (engine != null && Boolean.TRUE.equals(engine.get("ready")) ? " · " + getString(Json.num(engine, "gpuLayers", 0) > 0 ? R.string.d_gpu : R.string.d_cpu) : ""), 14, R.color.muted, false), 8);
        Show.Part let = Show.network(state);
        if (mine && let == null) actions(a, button(R.string.a_own_stop, "tonal", () -> atOnce(() -> machine.stopOwn())), button(R.string.net_look, "text", () -> { net = true; draw(); }));
        else actions(a, mine ? button(R.string.a_own_stop, "tonal", () -> atOnce(() -> machine.stopOwn())) : button(R.string.a_own_start, "primary", () -> { int pressed = machine.ownPressed(); act(() -> machine.startOwn(pressed)); }));
        part(b, R.string.s_lend, p.lend());
        if (agreed) add(b, text(getString(Boolean.TRUE.equals(lend.get("night")) ? R.string.t_when_night : R.string.t_when_always) + " · " + getString(R.string.d_until, date(until)), 14, R.color.muted, false), 8);
        Button end = button(R.string.a_end, "text", () -> atOnce(() -> machine.stopLending("withdraw")));
        if ("look".equals(p.lend().act())) actions(b, button(R.string.a_look, "primary", () -> { look = true; draw(); }));
        if ("stop".equals(p.lend().act())) actions(b, button(R.string.a_stop, "tonal", () -> atOnce(() -> machine.stopLending("pause"))), end);
        if ("again".equals(p.lend().act())) actions(b, button(R.string.a_again, "primary", () -> { int pressed = machine.lendPressed(); present(R.string.a_again_pin_title, notDone(), () -> machine.resume(pressed)); }), end);
        share(two, a, 1); share(two, b, 1);
        add(main, two, 0);
        if (mine && let != null) add(main, open(let), 16);

        Map<String, Object> tally = Json.map(lend.get("tally"));
        boolean worked = agreed || tally != null;
        long first = Json.num(own, "firstAnswerMs", -1);
        NumberFormat n = NumberFormat.getIntegerInstance();
        LinearLayout numbers = wide() ? row(16) : column(8);
        number(numbers, R.string.n_first, first < 0 ? getString(R.string.n_none) : getString(R.string.n_seconds, Math.round(first / 1000.0)));
        if (worked) number(numbers, R.string.n_jobs, n.format(Json.num(tally, "jobs", 0)));
        if (worked) number(numbers, R.string.n_units, n.format(Json.num(account, "balance", 0) + Json.num(account, "paidOut", 0)) + " EN");
        number(numbers, R.string.n_power, getString(R.string.n_not_measured));
        add(main, numbers, 16);
        if (worked) { LinearLayout more = wide() ? row(16) : column(16); share(more, recent((List<?>) lend.get("jobs"), n), 2); share(more, wallet(lend, account), 1); add(main, more, 16); }
        if (mine || p.lend().act() != null && p.lend().act().equals("stop")) foot.addView(button(R.string.a_all, "text", () -> atOnce(() -> machine.stopAll())));
    }
    private void part(LinearLayout card, int title, Show.Part p) {
        // Beside the title there is no room for it on a phone.
        LinearLayout line = wide() ? row(16) : column(8);
        heading(line, getString(title), 24, 0);
        add(line, chip(p.tone(), say(p.chip())), wide() ? 16 : 8);
        card.addView(line);
        if (p.body() != null) add(card, text(say(p.body()), 16, R.color.text, false), 8);
    }
    private View recent(List<?> jobs, NumberFormat n) {
        LinearLayout c = card();
        heading(c, getString(R.string.r_title), 16, 0);
        if (jobs.isEmpty()) { add(c, text(getString(R.string.r_none), 16, R.color.muted, false), 8); return c; }
        c.addView(cells(14, R.color.muted, getString(R.string.r_time), getString(R.string.r_length), getString(R.string.r_units), getString(R.string.r_state)));
        for (Object o : jobs) {
            Map<String, Object> j = Json.map(o);
            View edge = new View(this);
            edge.setBackgroundColor(getColor(R.color.border));
            c.addView(edge, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)));
            String none = getString(R.string.n_none);
            c.addView(cells(16, R.color.text, time(Json.num(j, "at", 0)), j.get("tokens") == null ? none : getString(R.string.r_tokens, Json.num(j, "tokens", 0)), Json.num(j, "earned", 0) > 0 ? n.format(Json.num(j, "earned", 0)) + " EN" : none, say(Show.job(j))));
        }
        return c;
    }
    private View cells(int size, int color, String... texts) {
        LinearLayout r = row(8);
        for (String t : texts) { TextView v = text(t, size, color, false); v.setPadding(0, dp(8), 0, dp(8)); r.addView(v, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1)); }
        return r;
    }
    private View wallet(Map<String, Object> lend, Map<String, Object> account) {
        LinearLayout c = card();
        heading(c, getString(R.string.d_wallet), 16, 0);
        TextView at = text(Json.str(lend, "wallet") == null ? getString(R.string.n_none) : Json.str(lend, "wallet"), 16, R.color.text, false);
        at.setTextIsSelectable(true);
        add(c, at, 8);
        long seen = Consent.seconds(Json.str(account, "at"));
        add(c, text(Boolean.TRUE.equals(lend.get("walletNext")) ? getString(R.string.d_wallet_wait) : seen < 0 ? getString(R.string.d_ledger_never) : getString(R.string.d_ledger, time(seen)), 14, R.color.muted, false), 8);
        if (!Boolean.TRUE.equals(lend.get("walletNext")) && Json.num(lend, "until", -1) > 0) actions(c, button(R.string.d_wallet_change, "text", () -> present(R.string.d_wallet_pin_title, R.string.p_not_confirmed, () -> machine.newWallet())));
        return c;
    }

    // ---------------------------------------------------------------- the model file

    private void modelBanner(String title) {
        Map<String, Object> m = Json.map(state.get("model"));
        long copied = Json.num(m, "copied", -1);
        if (copied >= 0) { banner("info", getString(R.string.p_model_copy, copied), null, 0, null); return; }
        if (Boolean.TRUE.equals(m.get("checking"))) { banner("info", getString(R.string.p_model_check), null, 0, null); return; }
        if (title == null) return;
        if ("disk-full".equals(m.get("copyProblem"))) title = "p_disk"; else if ("not-copied".equals(m.get("copyProblem"))) title = "p_failed"; else if (m.get("copyProblem") != null) title = "p_wrong_model";
        banner("bad", say(title), getString(R.string.p_model_body, machine.wantedFile()), R.string.p_model_pick, () -> startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"), PICK));
    }
    @Override protected void onActivityResult(int request, int result, Intent i) {
        Uri u = i == null ? null : i.getData();
        if (request != PICK || result != RESULT_OK || u == null) return;
        // Its own thread, so that the screen goes on showing how far it is, and leaving the screen does not end it.
        Context c = getApplicationContext();
        new Thread(() -> {
            Machine to = null;
            try { to = Machine.of(c); } catch (IOException | RuntimeException e) { Log.w("hataraku", "the model file was not copied", e); return; }
            try (Cursor q = c.getContentResolver().query(u, new String[] {OpenableColumns.SIZE}, null, null, null); InputStream in = c.getContentResolver().openInputStream(u)) {
                long bytes = q != null && q.moveToFirst() && !q.isNull(0) ? q.getLong(0) : -1;
                to.takeModel(in, bytes);
            } catch (IOException | RuntimeException e) { to.notTaken(); Log.w("hataraku", "the model file was not copied", e); }
        }, "model-copy").start();
    }

    // ---------------------------------------------------------------- how it looks

    /** As wide as the page may get. */
    private static final class Column extends LinearLayout {
        Column(Context c) { super(c); }
        @Override protected void onMeasure(int w, int h) { super.onMeasure(MeasureSpec.makeMeasureSpec(Math.min(MeasureSpec.getSize(w), Math.round(1184 * getResources().getDisplayMetrics().density)), MeasureSpec.EXACTLY), h); }
    }
    private boolean wide() { Configuration c = getResources().getConfiguration(); return c.screenWidthDp >= 840; }
    private int dp(float v) { return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics())); }
    /** The text a name of {@link Show} stands for. test/core.test.mts checks that all of them exist. */
    @SuppressWarnings("DiscouragedApi") private String say(String name) { return getString(getResources().getIdentifier(name, "string", getPackageName())); }
    private String date(long at) { return DateFormat.getDateInstance(DateFormat.LONG).format(new Date(at * 1000)); }
    private String time(long at) { return android.text.format.DateFormat.getTimeFormat(this).format(new Date(at * 1000)); }

    private LinearLayout column(int gap) { LinearLayout l = new LinearLayout(this); l.setOrientation(LinearLayout.VERTICAL); l.setTag(gap); return l; }
    private LinearLayout row(int gap) { LinearLayout l = new LinearLayout(this); l.setGravity(Gravity.CENTER_VERTICAL); l.setTag(gap); return l; }
    private void add(LinearLayout l, View v, int gap) {
        boolean across = l.getOrientation() == LinearLayout.HORIZONTAL;
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(across || v instanceof Button || v instanceof TextView && v.getTag() == "chip" ? ViewGroup.LayoutParams.WRAP_CONTENT : ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        if (l.getChildCount() > 0) { if (across) p.setMarginStart(dp(gap)); else p.topMargin = dp(gap); }
        l.addView(v, p);
    }
    /** Side by side with the same height on a wide screen, one below the other on a narrow one. */
    private void share(LinearLayout l, View v, int weight) {
        boolean across = l.getOrientation() == LinearLayout.HORIZONTAL;
        LinearLayout.LayoutParams p = across ? new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, weight) : new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        if (l.getChildCount() > 0) { if (across) p.setMarginStart(dp((int) l.getTag())); else p.topMargin = dp((int) l.getTag()); }
        l.addView(v, p);
    }
    private TextView text(String s, int size, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s); t.setTextSize(size); t.setTextColor(getColor(color)); t.setLineSpacing(0, 1.15f);
        if (bold) t.setTypeface(BOLD);
        return t;
    }
    private void heading(LinearLayout l, String s, int size, int gap) { TextView t = text(s, size, R.color.text, true); t.setAccessibilityHeading(true); add(l, t, gap); }
    private void fact(LinearLayout table, int name, String value, View choice) {
        LinearLayout r = wide() ? row(0) : column(0), right = column(0);
        r.setGravity(Gravity.TOP); r.setPadding(0, dp(10), 0, dp(10));
        r.addView(text(getString(name), 14, R.color.muted, false), new LinearLayout.LayoutParams(wide() ? dp(160) : ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        if (choice != null) right.addView(choice);
        right.addView(text(value, 16, R.color.text, false));
        r.addView(right, wide() ? new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1) : new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        View edge = new View(this);
        edge.setBackgroundColor(getColor(R.color.border));
        table.addView(r);
        table.addView(edge, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)));
    }
    private void number(LinearLayout l, int name, String value) {
        LinearLayout c = column(0);
        c.setPadding(dp(16), dp(16), dp(16), dp(16));
        c.setBackground(box(R.color.background, R.color.border, 12));
        c.addView(text(getString(name), 14, R.color.muted, false));
        TextView v = text(value, 24, R.color.text, true);
        // The same line for digits and for Japanese, whose font is higher.
        v.setFallbackLineSpacing(false); v.setLineHeight(dp(36));
        c.addView(v);
        share(l, c, 1);
    }
    private LinearLayout card() { LinearLayout c = column(8); c.setPadding(dp(24), dp(24), dp(24), dp(24)); c.setBackground(box(R.color.surface, 0, 16)); return c; }
    /** At the lower edge of a card, so that those of two cards stand on one line. */
    private void actions(LinearLayout card, Button... all) {
        View push = new View(this);
        card.addView(push, new LinearLayout.LayoutParams(0, 0, 1));
        LinearLayout r = wide() ? row(16) : column(8);
        for (Button b : all) add(r, b, wide() ? 16 : 8);
        add(card, r, 12);
        // A button without an edge stands with its text on the line of the other texts.
        if (all[0].getId() == R.string.d_wallet_change) ((LinearLayout.LayoutParams) r.getLayoutParams()).setMarginStart(dp(-8));
    }
    private void banner(String tone, String title, String body, int action, Runnable press) {
        LinearLayout b = column(8);
        b.setPadding(dp(16), dp(16), dp(16), dp(16));
        b.setBackground(box(tone.equals("bad") ? R.color.error_container : tone.equals("warn") ? R.color.warning_container : R.color.container, 0, 12));
        b.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        b.addView(text(title, 16, R.color.text, true));
        if (body != null) add(b, text(body, 16, R.color.text, false), 4);
        if (action != 0) add(b, button(action, "tonal", press), 8);
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        p.bottomMargin = dp(16);
        main.addView(b, p);
    }
    private TextView chip(String tone, String s) {
        int fill = tone.equals("warn") ? R.color.warning_container : tone.equals("bad") ? R.color.error_container : R.color.container;
        TextView t = text(s, 14, tone.equals("good") ? R.color.good : tone.equals("warn") ? R.color.warning : tone.equals("bad") ? R.color.error : R.color.text, false);
        t.setPadding(dp(12), dp(4), dp(12), dp(4)); t.setBackground(box(fill, 0, 999)); t.setTag("chip");
        return t;
    }
    private Button button(int name, String kind, Runnable press) {
        Button b = new Button(this);
        int fill = kind.equals("primary") ? R.color.primary : kind.equals("tonal") ? R.color.background : 0;
        b.setId(name); b.setText(name); b.setAllCaps(false); b.setTextSize(16); b.setTypeface(BOLD); b.setStateListAnimator(null);
        b.setTextColor(getColor(kind.equals("primary") ? R.color.on_primary : R.color.primary));
        b.setMinHeight(dp(48)); b.setMinimumHeight(dp(48)); int side = kind.equals("text") ? 8 : 24;
        b.setMinWidth(dp(48)); b.setMinimumWidth(dp(48)); b.setPadding(dp(side), 0, dp(side), 0);
        StateListDrawable s = new StateListDrawable();
        s.addState(new int[] {android.R.attr.state_focused}, box(fill, R.color.text, 999, 3));
        s.addState(new int[] {}, box(fill, kind.equals("tonal") ? R.color.border : 0, 999));
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(getColor(R.color.muted) & 0x40FFFFFF), s, box(R.color.text, 0, 999)));
        b.setOnClickListener(v -> press.run());
        return b;
    }
    private Drawable box(int fill, int edge, int radius) { return box(fill, edge, radius, 1); }
    private Drawable box(int fill, int edge, int radius, int width) {
        GradientDrawable d = new GradientDrawable();
        d.setCornerRadius(dp(radius));
        if (fill != 0) d.setColor(getColor(fill));
        if (edge != 0) d.setStroke(dp(width), getColor(edge));
        return d;
    }
}
