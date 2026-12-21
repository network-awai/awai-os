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
            if (request != GENERATE || pending == null || data == null
                || !trusted("network.awai.home") || !trusted(MODEL)) return;
            Intent reply = relay(pending, result, data);
            if (reply != null) setResult(result, reply);
        } catch (RuntimeException invalid) { setResult(RESULT_CANCELED); }
        finally { pending=null; finish(); }
    }

    // Only freshly built intents cross into Home. Never forward provider extras or free-form errors.
    static Intent relay(String pending, int result, Intent data) {
        if (!pending.equals(data.getStringExtra("requestId"))) return null;
        if (result == RESULT_CANCELED && "awai.inference.failure.v1".equals(data.getStringExtra("schema"))) {
            String error = data.getStringExtra("error");
            if (error == null) return null;
            String reason;
            switch (error) {
                case "denied": case "cancelled": reason = "cancelled"; break;
                case "model-not-loaded": reason = "model-needed"; break;
                case "model-digest-mismatch": case "model-load-failed": reason = "model-failed"; break;
                case "context-limit": case "prompt-limit": reason = "too-long"; break;
                case "busy": case "timeout": reason = error; break;
                default: return null;
            }
            Intent out = new Intent("awai.manimani.failure.v1").putExtra("requestId",pending).putExtra("reason",reason);
            // A refusal and a stop after approval have the same public reason.
            return withReview(data, out, "denied".equals(error) ? "declined" : "approved");
        }
        if (result != RESULT_OK) return null;
        String answer = data.getStringExtra("text");
        int tokens = data.getIntExtra("outputTokens",-1);
        if (tokens < 0 || tokens > 256 || !"awai.inference.result.v1".equals(data.getStringExtra("schema")) ||
            !"llama.cpp".equals(data.getStringExtra("engine")) || !"text".equals(data.getStringExtra("modality")) ||
            answer == null || answer.trim().isEmpty() || answer.getBytes(StandardCharsets.UTF_8).length > 65536) return null;
        Intent out = new Intent("awai.manimani.reply.v1").putExtra("requestId",pending).putExtra("text",answer);
        if (data.hasExtra("modelId")) {
            String model = data.getStringExtra("modelId");
            if (model == null || !model.matches("[a-z0-9][a-z0-9._-]{0,63}")) return null;
            out.putExtra("modelId",model).putExtra("outputTokens",tokens).putExtra("engine","llama.cpp");
        }
        if (!out.hasExtra("modelId") && data.hasExtra("generationReview")) return null;
        return withReview(data, out, "approved");
    }

    // A missing observation stays unknown. Never infer consent or copy this field into a request.
    private static Intent withReview(Intent data, Intent out, String expected) {
        if (!data.hasExtra("generationReview")) return out;
        if (!expected.equals(data.getStringExtra("generationReview"))) return null;
        return out.putExtra("generationReview", expected);
    }
}
