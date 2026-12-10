package network.awai.installer;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.text.DateFormat;
import java.util.Date;

/** Trusted, local settings surface for the OS installer. No intent extras change approval. */
public final class UpdateApprovalActivity extends Activity {
    private static final long ALLOW_DELAY_MS = 600;
    private OsUpdateAuthority authority;
    private String repository;
    private TextView status;
    private Button enable;
    private Button stop;
    private AlertDialog confirmation;

    @Override public void onCreate(Bundle savedState) {
        super.onCreate(savedState);
        getWindow().setHideOverlayWindows(true);
        authority = AwaiUpdateInstallerService.openAuthority(this);
        repository = AwaiUpdateInstallerService.configuredRepositoryUrl();

        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int padding = Math.round(24 * getResources().getDisplayMetrics().density);
        content.setPadding(padding, padding, padding, padding);
        TextView details = new TextView(this);
        details.setText(repository == null ? "このイメージには署名付き配信先が設定されていません。"
                : "署名付きアプリ更新\n" + repository
                    + "\n\nAwai Store がこの配信先の更新情報と APK を取得し、条件を満たす更新を Awai OS が適用します。"
                    + "配信先には IP アドレス、取得時刻、要求したアプリの情報が伝わります。"
                    + "\n\n従量制でないネットワークに限ります。有効期限は90日間です。");
        content.addView(details);
        status = new TextView(this);
        content.addView(status);
        enable = new Button(this);
        enable.setText("自動適用を許可");
        content.addView(enable);
        stop = new Button(this);
        stop.setText("自動適用を停止");
        content.addView(stop);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(content);
        setContentView(scroll);

        enable.setFilterTouchesWhenObscured(true);
        stop.setFilterTouchesWhenObscured(true);
        enable.setOnClickListener(v -> confirm());
        stop.setOnClickListener(v -> save(false));
        render();
    }

    @Override protected void onResume() {
        super.onResume();
        render();
    }

    @Override protected void onPause() {
        if (confirmation != null) confirmation.dismiss();
        super.onPause();
    }

    private void render() {
        long expiry = authority == null ? 0 : authority.approvalExpiry();
        status.setText(expiry == 0 ? "自動適用は無効です。"
                : "有効期限 " + DateFormat.getDateTimeInstance().format(new Date(expiry * 1000)));
        enable.setEnabled(repository != null && expiry == 0);
        stop.setVisibility(expiry == 0 ? View.GONE : View.VISIBLE);
    }

    private void confirm() {
        if (repository == null || authority == null || !hasWindowFocus() || confirmation != null) return;
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("署名付き更新の自動適用を許可しますか")
                .setMessage(repository + "\n\nインストール済みのアプリのうち、配布元と内容を検証でき、"
                        + "権限や外部操作の範囲が増えない更新を自動で適用します。")
                .setNegativeButton(android.R.string.cancel, null)
                .setPositiveButton("許可", (d, which) -> {
                    if (dialogHasFocus()) save(true);
                }).create();
        confirmation = dialog;
        dialog.setOnDismissListener(d -> confirmation = null);
        if (dialog.getWindow() != null) dialog.getWindow().setHideOverlayWindows(true);
        dialog.show();
        Button allow = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
        allow.setFilterTouchesWhenObscured(true);
        allow.setEnabled(false);
        allow.postDelayed(() -> {
            if (confirmation == dialog && dialog.isShowing()) allow.setEnabled(true);
        }, ALLOW_DELAY_MS);
    }

    private boolean dialogHasFocus() {
        return confirmation != null && confirmation.getWindow() != null
                && confirmation.getWindow().getDecorView().hasWindowFocus();
    }

    private void save(boolean allowed) {
        if (authority == null) return;
        try {
            if (allowed) authority.grantAfterConfirmation();
            else authority.revoke();
            render();
        } catch (IllegalStateException unavailable) {
            status.setText("更新設定を保存できませんでした。");
        }
    }
}
