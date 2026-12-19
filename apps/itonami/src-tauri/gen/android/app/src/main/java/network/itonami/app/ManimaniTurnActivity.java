package network.itonami.app;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.PermissionInfo;
import android.os.Bundle;
import android.view.WindowManager;
import java.nio.charset.StandardCharsets;

/** Native adapter for the Android product APK. No URI grants, remote routes or relay of arbitrary intents.
 * The signed, allowlisted inference app still presents its own per-generation confirmation. */
public final class ManimaniTurnActivity extends Activity {
    private static final String MODEL = "network.awai.murakumo";
    private static final int GENERATE = 4534;
    private String pending;

    private boolean trusted(String name) {
        return SessionPublishers.trusted(this, name)
            && (!MODEL.equals(name) || getPackageManager().checkSignatures(getPackageName(), MODEL) == PackageManager.SIGNATURE_MATCH);
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        if (android.os.Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false);
        setResult(RESULT_CANCELED);
        try {
            String caller = getCallingPackage();
            if (!"network.awai.home".equals(caller) || !trusted(caller) || !trusted(MODEL) ||
                !"network.itonami.app".equals(getPackageName()) || state != null) { finish(); return; }
            PermissionInfo permission = getPackageManager().getPermissionInfo("network.awai.permission.LOCAL_INFERENCE", 0);
            if (!MODEL.equals(permission.packageName) ||
                permission.protectionLevel != PermissionInfo.PROTECTION_SIGNATURE ||
                checkSelfPermission("network.awai.permission.LOCAL_INFERENCE") != PackageManager.PERMISSION_GRANTED) {
                finish(); return;
            }
            Intent in = getIntent();
            String id = in.getStringExtra("requestId");
            String text = in.getStringExtra("prompt");
            if (!"awai.manimani.turn.v1".equals(in.getAction()) || id == null || !id.matches("[a-f0-9-]{36}") ||
                text == null || text.trim().isEmpty() || text.getBytes(StandardCharsets.UTF_8).length > 6144) {
                finish(); return;
            }
            pending = id;
            startActivityForResult(new Intent().setClassName(MODEL, MODEL+".InferenceRequestActivity")
                .putExtra("schema","awai.inference.request.v1").putExtra("requestId",id)
                .putExtra("modality","text").putExtra("maxTokens",256)
                .putExtra("prompt","あなたは営の Manimani です。端末での操作や実行結果を推測せず、次の質問に答えてください。\n"+text), GENERATE);
        } catch (Exception unavailable) { finish(); }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        try {
            if (request != GENERATE || result != RESULT_OK || pending == null || data == null
                || !trusted("network.awai.home") || !trusted(MODEL)) return;
            String answer = data.getStringExtra("text");
            int tokens = data.getIntExtra("outputTokens",-1);
            if (!pending.equals(data.getStringExtra("requestId")) || tokens < 0 || tokens > 256 ||
                !"awai.inference.result.v1".equals(data.getStringExtra("schema")) ||
                !"llama.cpp".equals(data.getStringExtra("engine")) || !"text".equals(data.getStringExtra("modality")) ||
                answer == null || answer.trim().isEmpty() || answer.getBytes(StandardCharsets.UTF_8).length > 65536) return;
            setResult(RESULT_OK,new Intent("awai.manimani.reply.v1").putExtra("requestId",pending).putExtra("text",answer));
        } catch (RuntimeException invalid) { setResult(RESULT_CANCELED); }
        finally { pending=null; finish(); }
    }
}
