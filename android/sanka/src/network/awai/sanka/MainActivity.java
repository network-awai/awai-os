package network.awai.sanka;

import android.app.Activity;
import network.awai.systembars.SystemBars;
import android.graphics.Insets;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.os.Bundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.text.DateFormat;
import java.text.NumberFormat;
import java.util.Date;
import java.util.Locale;

/**
 * ADR 0027 V4 (AWAI-3123): the owner's confirmation and acceptance cards, drawn by this native
 * Activity from the exact bytes it signs. No WebView, dapp or model draws them.
 *
 * <p>A request arrives as files in this app's private storage: {@code request.kind} ("order" or
 * "acceptance"), {@code request.bin} (the canonical order or receipt bytes) and, for acceptance,
 * {@code answer.json} (the canonical answer message whose CID the receipt names). The card shows
 * fields parsed from those bytes and signs the bytes' CID. A signature is made only after a tap on
 * this Activity's own button, with a non-exportable P-256 key from Android Keystore. The result is
 * written to {@code result.json}. The key is a device key standing in for the owner's Passkey or
 * wallet (ADR 0026 D13); it requires no user authentication on this build.
 */
public final class MainActivity extends Activity {
    static final String ALIAS = "awai.sanka.owner-approval";
    static final byte[] CID_PREFIX = {0x01, (byte) 0xa9, 0x02, 0x12, 0x20};
    static final String BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

    private LinearLayout root;
    private boolean detailsOpen;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        detailsOpen = state != null && state.getBoolean("details");
        SystemBars.applyForUiMode(this, getResources().getConfiguration());
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setOnApplyWindowInsetsListener((v, insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsets.CONSUMED;
        });
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(24), dp(24), dp(24), dp(24));
        // A column that stays readable on a tablet: full width up to 600 dp, then centred.
        int width = getResources().getConfiguration().screenWidthDp > 600 ? dp(600) : FrameLayout.LayoutParams.MATCH_PARENT;
        scroll.addView(root, new FrameLayout.LayoutParams(width, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER_HORIZONTAL));
        setContentView(scroll);
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putBoolean("details", detailsOpen);
    }

    @Override
    protected void onResume() {
        super.onResume();
        render();
    }

    private void render() {
        root.removeAllViews();
        try {
            String spki = ensureKey();
            File kind = file("request.kind");
            if (!kind.exists()) {
                title(R.string.idle_title);
                text(getString(R.string.idle_body));
                details(new String[][] {{getString(R.string.field_owner_key), spki}});
                return;
            }
            String k = read(kind).trim();
            byte[] bytes = Files.readAllBytes(file("request.bin").toPath());
            if ("order".equals(k)) {
                orderCard(bytes);
            } else if ("acceptance".equals(k)) {
                acceptanceCard(bytes);
            } else {
                refuseCard(R.string.refuse_unknown_kind, null);
            }
        } catch (Exception e) {
            refuseCard(R.string.refuse_unreadable, e);
        }
    }

    private void orderCard(byte[] bytes) throws Exception {
        JSONObject o = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
        String cid = cid(bytes);
        if (!"awai.order/1".equals(o.optString("kind"))) {
            refuseCard(R.string.refuse_not_order, null);
            return;
        }
        title(R.string.order_title);
        row(R.string.field_amount, number(o.optString("amount")) + " " + o.optString("asset"));
        row(R.string.field_value_class, valueClass(o.optString("value-class")));
        row(R.string.field_provider, o.optString("provider"));
        row(R.string.field_expires, time(o.optLong("expires-at") * 1000));
        row(R.string.field_data, categories(o.optJSONArray("data-categories")));
        row(R.string.field_max_tokens, number(o.optString("max-tokens")));
        row(R.string.field_demand, demand(o.optString("demand")));
        JSONObject m = o.optJSONObject("model");
        details(new String[][] {
                {getString(R.string.field_order_id), cid},
                {getString(R.string.field_model_revision), m == null ? "" : m.optString("revision")},
                {getString(R.string.field_model_digest), m == null ? "" : m.optString("digest")}});
        buttons(R.string.order_approve, R.string.order_deny, verdict ->
                sign("awai.sanka.approval/1\norder=" + cid + "\nverdict=" + verdict + "\nat=" + System.currentTimeMillis()),
                "approve", "deny");
    }

    private void acceptanceCard(byte[] receiptBytes) throws Exception {
        JSONObject r = new JSONObject(new String(receiptBytes, StandardCharsets.UTF_8));
        byte[] answerBytes = Files.readAllBytes(file("answer.json").toPath());
        String answerCid = cid(answerBytes);
        if (!"awai.work-receipt/1".equals(r.optString("kind")) || !answerCid.equals(r.optString("output"))) {
            refuseCard(R.string.refuse_mismatch, null);
            return;
        }
        String receiptCid = cid(receiptBytes);
        JSONObject answer = new JSONObject(new String(answerBytes, StandardCharsets.UTF_8));
        JSONObject measured = r.optJSONObject("measured");
        JSONObject m = r.optJSONObject("model");
        String order = r.optString("order");
        title(R.string.acceptance_title);
        row(R.string.field_answer, answer.optString("content"));
        row(R.string.field_provider, r.optString("provider"));
        row(R.string.field_measured, measured == null ? "" : getString(R.string.measured_tokens,
                number(measured.optString("prompt-tokens")), number(measured.optString("completion-tokens"))));
        details(new String[][] {
                {getString(R.string.field_receipt_id), receiptCid},
                {getString(R.string.field_order_id), order},
                {getString(R.string.field_node), r.optString("node")},
                {getString(R.string.field_model_digest), m == null ? "" : m.optString("digest")}});
        buttons(R.string.acceptance_accept, R.string.acceptance_reject, verdict ->
                sign("awai.sanka.acceptance/1\norder=" + order + "\nreceipt=" + receiptCid
                        + "\nverdict=" + verdict + "\nat=" + System.currentTimeMillis()),
                "accept", "reject");
    }

    interface Signer { void run(String verdict) throws Exception; }

    private void buttons(int yes, int no, Signer signer, String yesVerdict, String noVerdict) {
        // One under the other, so a long label never cuts the other one off.
        root.addView(button(yes, signer, yesVerdict));
        root.addView(button(no, signer, noVerdict));
    }

    private Button button(int text, Signer signer, String verdict) {
        Button b = plainButton(text);
        // Refuse taps that pass through another app's overlay (tapjacking).
        b.setFilterTouchesWhenObscured(true);
        b.setOnClickListener((View v) -> {
            try {
                signer.run(verdict);
                done(verdict);
            } catch (Exception e) {
                refuseCard(R.string.refuse_sign_failed, e);
            }
        });
        return b;
    }

    private Button plainButton(int text) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setMinHeight(dp(48));
        // A ring that a keyboard user can see: the default focus tint is only about 1.3:1.
        GradientDrawable ring = new GradientDrawable();
        ring.setColor(Color.TRANSPARENT);
        ring.setCornerRadius(dp(6));
        ring.setStroke(dp(3), dark() ? 0xFFA8C7FA : 0xFF0B57D0);
        StateListDrawable focus = new StateListDrawable();
        focus.addState(new int[] {android.R.attr.state_focused}, ring);
        b.setForeground(focus);
        return b;
    }

    private void sign(String payload) throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        Signature s = Signature.getInstance("SHA256withECDSA");
        s.initSign((PrivateKey) ks.getKey(ALIAS, null));
        s.update(payload.getBytes(StandardCharsets.UTF_8));
        JSONObject result = new JSONObject();
        result.put("payload", payload);
        result.put("sig", Base64.encodeToString(s.sign(), Base64.NO_WRAP));
        result.put("spki", ensureKey());
        write(file("result.json"), result.toString().getBytes(StandardCharsets.UTF_8));
        // One request, one answer.
        file("request.kind").delete();
        file("request.bin").delete();
        file("answer.json").delete();
    }

    private void done(String verdict) {
        root.removeAllViews();
        title(R.string.done_title);
        text(getString("approve".equals(verdict) ? R.string.done_approve
                : "deny".equals(verdict) ? R.string.done_deny
                : "accept".equals(verdict) ? R.string.done_accept : R.string.done_reject));
    }

    private String ensureKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (!ks.containsAlias(ALIAS)) {
            KeyPairGenerator g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore");
            g.initialize(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                    .build());
            g.generateKeyPair();
        }
        String spki = Base64.encodeToString(ks.getCertificate(ALIAS).getPublicKey().getEncoded(), Base64.NO_WRAP);
        File owner = file("owner.json");
        if (!owner.exists()) {
            JSONObject o = new JSONObject();
            o.put("kind", "awai.sanka.owner-key/1");
            o.put("spki", spki);
            write(owner, o.toString().getBytes(StandardCharsets.UTF_8));
        }
        return spki;
    }

    // -- CIDv1, dag-json, sha2-256, lower-case base32: the CID of the exact bytes received --

    static String cid(byte[] bytes) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
        byte[] raw = new byte[CID_PREFIX.length + digest.length];
        System.arraycopy(CID_PREFIX, 0, raw, 0, CID_PREFIX.length);
        System.arraycopy(digest, 0, raw, CID_PREFIX.length, digest.length);
        StringBuilder out = new StringBuilder("b");
        int buffer = 0, bits = 0;
        for (byte b : raw) {
            buffer = (buffer << 8) | (b & 0xff);
            bits += 8;
            while (bits >= 5) {
                out.append(BASE32.charAt((buffer >> (bits - 5)) & 31));
                bits -= 5;
            }
        }
        if (bits > 0) out.append(BASE32.charAt((buffer << (5 - bits)) & 31));
        return out.toString();
    }

    // -- views and files --

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private boolean dark() {
        return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    /** Text colours with at least 4.5:1 on the window background; the platform default is fainter. */
    private int ink() { return dark() ? 0xFFE6E6EA : 0xFF1B1B1F; }

    private int label() { return dark() ? 0xFFB4B6C0 : 0xFF55575F; }

    private void title(int text) {
        TextView t = new TextView(this);
        t.setTextColor(ink());
        t.setText(text);
        t.setTextSize(22);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, 0, 0, dp(16));
        t.setAccessibilityHeading(true);
        root.addView(t);
    }

    private void text(String value) {
        TextView t = new TextView(this);
        t.setTextColor(ink());
        t.setText(value);
        t.setTextSize(16);
        t.setPadding(0, 0, 0, dp(16));
        root.addView(t);
    }

    private void row(int name, String value) {
        row(root, getString(name), value);
    }

    private void row(LinearLayout parent, String name, String value) {
        TextView n = new TextView(this);
        n.setText(name);
        n.setTextSize(14);
        n.setTextColor(label());
        TextView v = new TextView(this);
        v.setText(value.isEmpty() ? getString(R.string.unknown) : value);
        v.setTextSize(16);
        v.setTextColor(ink());
        v.setTextIsSelectable(true);
        v.setPadding(0, 0, 0, dp(12));
        parent.addView(n);
        parent.addView(v);
    }

    /** Identifiers and digests: shown in full, behind one named control. */
    private void details(String[][] rows) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        for (String[] r : rows) row(box, r[0], r[1]);
        Button toggle = plainButton(R.string.details_show);
        Runnable show = () -> {
            box.setVisibility(detailsOpen ? View.VISIBLE : View.GONE);
            toggle.setText(detailsOpen ? R.string.details_hide : R.string.details_show);
        };
        toggle.setOnClickListener(v -> {
            detailsOpen = !detailsOpen;
            show.run();
        });
        show.run();
        root.addView(toggle);
        root.addView(box);
    }

    private void refuseCard(int why, Exception cause) {
        root.removeAllViews();
        title(R.string.refuse_title);
        text(getString(why));
        if (cause != null) details(new String[][] {{getString(R.string.field_error), cause.getClass().getSimpleName()}});
    }

    private Locale locale() {
        return getResources().getConfiguration().getLocales().get(0);
    }

    private String valueClass(String value) {
        if ("devnet".equals(value)) return getString(R.string.value_devnet);
        if ("simulation".equals(value)) return getString(R.string.value_simulation);
        return value;
    }

    /** Digits grouped for the reader's locale. Anything that is not a plain number is shown as it came. */
    private String number(String value) {
        if (!value.matches("[0-9]{1,40}(\\.[0-9]{1,18})?")) return value;
        BigDecimal n = new BigDecimal(value);
        NumberFormat f = NumberFormat.getNumberInstance(locale());
        f.setMinimumFractionDigits(n.scale());
        f.setMaximumFractionDigits(n.scale());
        return f.format(n);
    }

    private String time(long ms) {
        return DateFormat.getDateTimeInstance(DateFormat.LONG, DateFormat.LONG, locale()).format(new Date(ms));
    }

    /** A known value in the reader's language; an unknown one is shown exactly as it came. */
    private String demand(String value) {
        return "owner-internal".equals(value) ? getString(R.string.demand_owner_internal) : value;
    }

    private String category(String value) {
        return "prompt".equals(value) ? getString(R.string.data_prompt) : value;
    }

    private String categories(JSONArray a) {
        if (a == null) return "";
        StringBuilder s = new StringBuilder();
        for (int i = 0; i < a.length(); i++) s.append(i == 0 ? "" : ", ").append(category(a.optString(i)));
        return s.toString();
    }

    private File file(String name) { return new File(getFilesDir(), name); }

    private static String read(File f) throws Exception {
        return new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
    }

    private static void write(File f, byte[] data) throws Exception {
        File tmp = new File(f.getPath() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(data);
            out.getFD().sync();
        }
        if (!tmp.renameTo(f)) throw new IllegalStateException("rename");
    }
}
