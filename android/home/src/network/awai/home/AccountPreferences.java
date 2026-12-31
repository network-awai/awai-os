package network.awai.home;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.KeyguardManager;
import android.content.Intent;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;
import java.text.Collator;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Objects;

/** Account preferences stay in native Home views, including the first-run dialog. */
final class AccountPreferences {
    private enum Text {
        TITLE("Account settings", "アカウント設定"),
        COUNTRY("Country or region", "国・地域"),
        CHOOSE("Choose a country or region", "国・地域を選ぶ"),
        EARTH("No country specified (decentralized)", "国を指定しない（分散型）"),
        CONDITIONS("Use Awai without country-specific recommendations or guidance. Service eligibility, safety and legal restrictions still apply.",
                "国別のおすすめや案内を選ばずに使います。サービスの利用条件と、安全・法令上の制限は引き続き適用されます。"),
        AGE("Self-declared age group", "年齢区分（自己申告）"),
        UNDER_13("Under 13", "13歳未満"), TEEN("13–17", "13〜17歳"), ADULT("18 and over", "18歳以上"),
        LOCK_NEEDED("Changing or removing your age group asks for your screen lock.", "年齢区分の変更と削除では、画面ロックを確認します。"),
        REMOVE("Remove age group", "年齢区分を削除"), REMOVE_NOW("Remove", "削除"),
        REMOVE_BODY("This erases the age group and country of this account from this device. Some apps and features are limited until you save your age group again.",
                "このアカウントの年齢区分と国・地域を、この端末から消します。もう一度保存するまで、一部のアプリや機能が制限されます。"),
        RESTRICTED("Some apps and features are limited until you save your age group.",
                "年齢区分を保存するまで、一部のアプリや機能が制限されます。"),
        DATA("Storage, correction and deletion", "保存・訂正・削除について"),
        PURPOSE("This device uses your country for display preferences and your self-declared age group for local restrictions. These settings stay on this device for each account.",
                "国は表示や案内の選好に、自己申告した年齢区分はこの端末の制限に使います。アカウントごとに、この端末内に保存します。"),
        CORRECTION("You can correct your age group here, for example after a mistake or when you reach a new age group. The new choice applies to the Store right away.",
                "誤入力や年齢到達のときは、この画面で年齢区分を訂正できます。ストアの制限はすぐに切り替わります。"),
        DELETION("Removing the age group erases it for this account only. Removing an Android user or profile erases its local settings.",
                "年齢区分を削除すると、このアカウントの分だけが消えます。Android のユーザーやプロファイルを削除すると、その範囲の端末内設定が消去されます。"),
        UNAVAILABLE("Unlock your device and check your account link, then try again.",
                "ロックを解除し、アカウントの連携を確認してから再試行してください。"),
        READING("Reading your account settings…", "アカウント設定を読み込んでいます…"),
        CHECK_FAILED("Nothing was saved: Home couldn’t check your account in time. Keep the device unlocked, wait a moment, then press Save again.",
                "まだ保存していません。アカウントの確認が時間内に終わりませんでした。画面ロックを解除したまま少し待ってから、もう一度「保存」を押してください。"),
        SAVE_FAILED("Couldn’t save. Close and reopen account settings to try again.",
                "保存できませんでした。画面を閉じ、アカウント設定を開き直してください。"),
        RETRY("Try again", "再試行"), CLOSE("Close", "閉じる"), CANCEL("Cancel", "キャンセル"), SAVE("Save", "保存"),
        SAVING("Saving…", "保存しています…");

        final String en;
        final String ja;
        Text(String en, String ja) { this.en = en; this.ja = ja; }
    }

    private static final int CONFIRM = 0x181;
    private final Activity activity;
    private final Locale locale;
    private boolean active;
    private java.util.function.Consumer<Boolean> confirming;

    AccountPreferences(Activity activity) {
        this.activity = activity;
        locale = activity.getResources().getConfiguration().getLocales().get(0);
    }

    static String title(Activity activity) {
        return copy(Text.TITLE, activity.getResources().getConfiguration().getLocales().get(0));
    }

    private static String copy(Text text, Locale locale) {
        return "ja".equals(locale.getLanguage()) ? text.ja : text.en;
    }

    private String t(Text text) { return copy(text, locale); }

    void open(Runnable setupComplete) {
        if (active || activity.isFinishing()) return;
        active = true;
        AlertDialog busy = new AlertDialog.Builder(activity).setTitle(t(Text.TITLE)).setMessage(t(Text.READING)).setCancelable(false).create();
        Handler main = new Handler(Looper.getMainLooper());
        Runnable slow = () -> { if (!gone()) showPrivate(busy); };
        main.postDelayed(slow, 500);
        Runnable ready = () -> { main.removeCallbacks(slow); if (busy.isShowing()) busy.dismiss(); };
        new Thread(() -> {
            try {
                String key = HostAccountProvider.patientProfileKey(activity);
                AccountProfile profile = AccountProfile.load(activity, key);
                activity.runOnUiThread(() -> {
                    ready.run();
                    if (gone()) return;
                    if (setupComplete != null && profile.complete()) {
                        active = false;
                        setupComplete.run();
                    } else {
                        edit(key, profile, setupComplete);
                    }
                });
            } catch (Exception unavailable) {
                activity.runOnUiThread(() -> { ready.run(); showUnavailable(setupComplete); });
            }
        }, "awai-account-preferences").start();
    }

    /** Asks for the screen lock now; an unlocked device alone is not enough. */
    private void confirmLock(java.util.function.Consumer<Boolean> answer) {
        KeyguardManager keyguard = activity.getSystemService(KeyguardManager.class);
        Intent ask = keyguard == null ? null : keyguard.createConfirmDeviceCredentialIntent(t(Text.TITLE), t(Text.LOCK_NEEDED));
        if (ask == null) {
            answer.accept(false);
            return;
        }
        confirming = answer;
        try {
            activity.startActivityForResult(ask, CONFIRM);
        } catch (RuntimeException unavailable) {
            confirming = null;
            answer.accept(false);
        }
    }

    boolean receive(int request, int result) {
        if (request != CONFIRM) return false;
        java.util.function.Consumer<Boolean> answer = confirming;
        confirming = null;
        if (answer != null) answer.accept(result == Activity.RESULT_OK);
        return true;
    }

    private boolean gone() { return activity.isFinishing() || activity.isDestroyed(); }
    private int dp(int n) { return Math.round(n * activity.getResources().getDisplayMetrics().density); }

    private void showUnavailable(Runnable setupComplete) {
        if (gone()) return;
        AlertDialog dialog = new AlertDialog.Builder(activity).setTitle(t(Text.TITLE))
                .setMessage(t(Text.UNAVAILABLE)).setNegativeButton(t(Text.CLOSE), null)
                .setPositiveButton(t(Text.RETRY), (d, w) -> {
                    active = false;
                    open(setupComplete);
                }).create();
        // The retry starts another load and owns the active flag.
        dialog.setOnCancelListener(d -> active = false);
        dialog.setButton(AlertDialog.BUTTON_NEGATIVE, t(Text.CLOSE), (d, w) -> active = false);
        showPrivate(dialog);
    }

    private void edit(String key, AccountProfile profile, Runnable setupComplete) {
        LinearLayout content = new LinearLayout(activity);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(24), dp(12), dp(24), dp(12));
        ScrollView scroll = new ScrollView(activity);
        scroll.addView(content);
        line(content, t(Text.COUNTRY));
        Button country = new Button(activity, null, android.R.attr.borderlessButtonStyle);
        country.setAllCaps(false);
        country.setMinHeight(dp(48));
        content.addView(country, new LinearLayout.LayoutParams(-1, -2));
        TextView conditions = line(content, t(Text.CONDITIONS));
        line(content, t(Text.AGE));
        RadioGroup ages = new RadioGroup(activity);
        for (AccountProfile.Age age : AccountProfile.Age.values()) {
            RadioButton choice = new RadioButton(activity);
            choice.setId(View.generateViewId());
            choice.setTag(age);
            choice.setText(ageLabel(age));
            choice.setMinHeight(dp(48));
            ages.addView(choice);
            if (age == profile.age) ages.check(choice.getId());
        }
        content.addView(ages, new LinearLayout.LayoutParams(-1, -2));
        if (profile.age == null && setupComplete == null) line(content, t(Text.RESTRICTED));
        line(content, t(Text.LOCK_NEEDED));
        Button remove = new Button(activity, null, android.R.attr.borderlessButtonStyle);
        remove.setAllCaps(false);
        remove.setMinHeight(dp(48));
        remove.setText(t(Text.REMOVE));
        if (profile.age != null) content.addView(remove, new LinearLayout.LayoutParams(-1, -2));
        Button data = new Button(activity, null, android.R.attr.borderlessButtonStyle);
        data.setAllCaps(false);
        data.setMinHeight(dp(48));
        data.setText(t(Text.DATA));
        data.setOnClickListener(v -> showPrivate(new AlertDialog.Builder(activity).setTitle(t(Text.DATA))
                .setMessage(String.join("\n\n", t(Text.PURPOSE), t(Text.CORRECTION), t(Text.DELETION)))
                .setPositiveButton(t(Text.CLOSE), null).create()));
        content.addView(data, new LinearLayout.LayoutParams(-1, -2));
        TextView status = line(content, "");
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        status.setVisibility(View.GONE);
        AlertDialog dialog = new AlertDialog.Builder(activity).setTitle(t(Text.TITLE)).setView(scroll)
                .setPositiveButton(t(Text.SAVE), null).setNegativeButton(t(Text.CANCEL), null).create();
        dialog.setOnDismissListener(d -> active = false);
        showPrivate(dialog);
        Button save = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
        String[] selected = { profile.country };
        Runnable update = () -> {
            country.setText(selected[0] == null ? t(Text.CHOOSE) : countryLabel(selected[0]));
            conditions.setVisibility(AccountProfile.EARTH.equals(selected[0]) ? View.VISIBLE : View.GONE);
            save.setEnabled(selected[0] != null && ages.getCheckedRadioButtonId() != -1);
        };
        update.run();
        country.setOnClickListener(v -> chooseCountry(selected[0], choice -> {
            selected[0] = choice;
            update.run();
        }));
        ages.setOnCheckedChangeListener((group, id) -> update.run());
        java.util.function.Consumer<Boolean> enable = on -> {
            dialog.setCancelable(on);
            dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(on);
            country.setEnabled(on);
            data.setEnabled(on);
            remove.setEnabled(on);
            for (int index = 0; index < ages.getChildCount(); index++) ages.getChildAt(index).setEnabled(on);
            if (on) update.run(); else save.setEnabled(false);
        };
        java.util.function.Consumer<Change> commit = change -> {
            status.setText(t(Text.SAVING));
            status.setVisibility(View.VISIBLE);
            new Thread(() -> {
                boolean saved = false, checked = false;
                LaunchAge.forget(); // from here on the old age group opens nothing
                try {
                    String current = HostAccountProvider.patientProfileKey(activity);
                    checked = true;
                    saved = Objects.equals(key, current) && change.apply();
                } catch (Exception unavailable) { /* Present the fixed refusal below. */ }
                LaunchAge.read(activity, null);
                boolean committed = saved, again = !checked;
                activity.runOnUiThread(() -> {
                    if (gone() || !dialog.isShowing()) return;
                    if (committed) {
                        dialog.dismiss();
                        if (setupComplete != null) setupComplete.run();
                    } else if (again) {
                        // The record was not touched, so the choices on the screen are still right.
                        status.setText(t(Text.CHECK_FAILED));
                        enable.accept(true);
                    } else {
                        // Reopening reads the record again; nothing is retried on an old view of it.
                        status.setText(t(Text.SAVE_FAILED));
                        dialog.setCancelable(true);
                        dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(true);
                    }
                });
            }, "awai-save-account-preferences").start();
        };
        java.util.function.Consumer<Change> confirmed = change -> confirmLock(ok -> {
            if (gone() || !dialog.isShowing()) return;
            if (ok) commit.accept(change); else enable.accept(true);
        });
        save.setOnClickListener(v -> {
            AccountProfile.Age age = (AccountProfile.Age) ages.findViewById(ages.getCheckedRadioButtonId()).getTag();
            String destination = selected[0];
            enable.accept(false);
            if (profile.age == null) commit.accept(() -> AccountProfile.save(activity, key, age, destination));
            else if (profile.age == age) commit.accept(() -> AccountProfile.save(activity, key, null, destination));
            else confirmed.accept(() -> AccountProfile.correct(activity, key, profile.age, age, destination));
        });
        remove.setOnClickListener(v -> showPrivate(new AlertDialog.Builder(activity).setTitle(t(Text.REMOVE))
                .setMessage(t(Text.REMOVE_BODY)).setNegativeButton(t(Text.CANCEL), null)
                .setPositiveButton(t(Text.REMOVE_NOW), (d, w) -> {
                    enable.accept(false);
                    confirmed.accept(() -> AccountProfile.remove(activity, key, profile.age));
                }).create()));
    }

    private interface Change { boolean apply() throws Exception; }

    private void chooseCountry(String selected, java.util.function.Consumer<String> picked) {
        Collator collation = Collator.getInstance(locale);
        List<String> choices = new ArrayList<>(AccountProfile.COUNTRIES);
        choices.sort((a, b) -> collation.compare(countryLabel(a), countryLabel(b)));
        choices.add(0, AccountProfile.EARTH);
        String[] labels = choices.stream().map(this::countryLabel).toArray(String[]::new);
        showPrivate(new AlertDialog.Builder(activity).setTitle(t(Text.COUNTRY))
                .setSingleChoiceItems(labels, choices.indexOf(selected), (d, index) -> {
                    picked.accept(choices.get(index));
                    d.dismiss();
                }).setNegativeButton(t(Text.CANCEL), null).create());
    }

    private String countryLabel(String code) {
        return AccountProfile.EARTH.equals(code) ? t(Text.EARTH) : new Locale("", code).getDisplayCountry(locale);
    }

    private String ageLabel(AccountProfile.Age age) {
        return t(Text.valueOf(age.name()));
    }

    private TextView line(LinearLayout content, String value) {
        TextView view = new TextView(activity);
        view.setText(value);
        view.setTextSize(14);
        view.setPadding(0, dp(4), 0, dp(4));
        content.addView(view);
        return view;
    }

    private void showPrivate(AlertDialog dialog) {
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        if (Build.VERSION.SDK_INT >= 31) dialog.getWindow().setHideOverlayWindows(true);
        dialog.show();
        int width = activity.getResources().getConfiguration().screenWidthDp;
        dialog.getWindow().setLayout(dp(Math.min(510, width - 32)), -2);
    }
}
