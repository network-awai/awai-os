package network.awai.home;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Build;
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
        IMMUTABLE("You can’t change your age group after saving.", "年齢区分は保存すると変更できません。"),
        RESTRICTED("Some apps and features are limited until you save your age group.",
                "年齢区分を保存するまで、一部のアプリや機能が制限されます。"),
        DATA("Storage, correction and deletion", "保存・訂正・削除について"),
        PURPOSE("This device uses your country for display preferences and your self-declared age group for local restrictions. These settings stay on this device for each account.",
                "国は表示や案内の選好に、自己申告した年齢区分はこの端末の制限に使います。アカウントごとに、この端末内に保存します。"),
        CORRECTION("Age review covers mistakes, a different primary user, requests from parents or guardians, and reaching a new age group. The review service is pending.",
                "誤入力、別の利用者の区分、保護者からの申出、年齢到達は訂正・再評価の対象です。受付は準備中です。"),
        DELETION("Removing an Android user or profile erases its local settings. Individual Awai account deletion is pending.",
                "Android のユーザーやプロファイルを削除すると、その範囲の端末内設定が消去されます。Awai アカウント単位の削除は準備中です。"),
        UNAVAILABLE("Unlock your device and check your account link, then try again.",
                "ロックを解除し、アカウントの連携を確認してから再試行してください。"),
        SAVE_FAILED("Couldn’t save. Close and reopen account settings to try again.",
                "保存できませんでした。画面を閉じ、アカウント設定を開き直してください。"),
        RETRY("Try again", "再試行"), CLOSE("Close", "閉じる"), CANCEL("Cancel", "キャンセル"), SAVE("Save", "保存"),
        SAVING("Saving…", "保存しています…");

        final String en;
        final String ja;
        Text(String en, String ja) { this.en = en; this.ja = ja; }
    }

    private final Activity activity;
    private final Locale locale;
    private boolean active;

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
        new Thread(() -> {
            try {
                String key = HostAccountProvider.profileKey(activity);
                AccountProfile profile = AccountProfile.load(activity, key);
                activity.runOnUiThread(() -> {
                    if (gone()) return;
                    if (setupComplete != null && profile.complete()) {
                        active = false;
                        setupComplete.run();
                    } else {
                        edit(key, profile, setupComplete);
                    }
                });
            } catch (Exception unavailable) {
                activity.runOnUiThread(() -> showUnavailable(setupComplete));
            }
        }, "awai-account-preferences").start();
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
        if (profile.age == null) {
            for (AccountProfile.Age age : AccountProfile.Age.values()) {
                RadioButton choice = new RadioButton(activity);
                choice.setId(View.generateViewId());
                choice.setTag(age);
                choice.setText(ageLabel(age));
                choice.setMinHeight(dp(48));
                ages.addView(choice);
            }
            content.addView(ages, new LinearLayout.LayoutParams(-1, -2));
            if (setupComplete == null) line(content, t(Text.RESTRICTED));
            line(content, t(Text.IMMUTABLE));
        } else {
            line(content, ageLabel(profile.age));
            line(content, t(Text.IMMUTABLE));
        }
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
            save.setEnabled(selected[0] != null && (profile.age != null || ages.getCheckedRadioButtonId() != -1));
        };
        update.run();
        country.setOnClickListener(v -> chooseCountry(selected[0], choice -> {
            selected[0] = choice;
            update.run();
        }));
        ages.setOnCheckedChangeListener((group, id) -> update.run());
        save.setOnClickListener(v -> {
            View choice = ages.findViewById(ages.getCheckedRadioButtonId());
            AccountProfile.Age declaration = choice == null ? null : (AccountProfile.Age) choice.getTag();
            dialog.setCancelable(false);
            dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(false);
            save.setEnabled(false);
            country.setEnabled(false);
            data.setEnabled(false);
            for (int index = 0; index < ages.getChildCount(); index++) ages.getChildAt(index).setEnabled(false);
            status.setText(t(Text.SAVING));
            status.setVisibility(View.VISIBLE);
            String destination = selected[0];
            new Thread(() -> {
                boolean saved = false;
                try {
                    saved = Objects.equals(key, HostAccountProvider.profileKey(activity)) &&
                            AccountProfile.save(activity, key, declaration, destination);
                } catch (Exception unavailable) { /* Present the fixed refusal below. */ }
                boolean committed = saved;
                activity.runOnUiThread(() -> {
                    if (gone() || !dialog.isShowing()) return;
                    if (committed) {
                        dialog.dismiss();
                        if (setupComplete != null) setupComplete.run();
                    } else {
                        status.setText(t(Text.SAVE_FAILED));
                        status.setVisibility(View.VISIBLE);
                        dialog.setCancelable(true);
                        dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setEnabled(true);
                    }
                });
            }, "awai-save-account-preferences").start();
        });
    }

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
