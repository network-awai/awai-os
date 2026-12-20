package network.awai.home;

import android.app.Activity;
import android.content.Intent;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/** Decode after the publisher, component and permission are rechecked. Do not pass through extras. */
final class ManimaniReceipt {
    final String text;
    final JSONObject details;

    private ManimaniReceipt(String text, JSONObject details) {
        this.text = text;
        this.details = details;
    }

    static ManimaniReceipt decode(String id, int result, Intent data) {
        try {
            if (data == null || !id.equals(data.getStringExtra("requestId"))) return null;
            if (result == Activity.RESULT_CANCELED && "awai.manimani.failure.v1".equals(data.getAction())) {
                String reason = data.getStringExtra("reason");
                if (reason == null || !reason.matches("cancelled|model-needed|model-failed|too-long|busy|timeout")) return null;
                return reviewed(null, new JSONObject().put("outcome", reason), data, "cancelled".equals(reason));
            }
            if (result != Activity.RESULT_OK || !"awai.manimani.reply.v1".equals(data.getAction())) return null;
            String text = data.getStringExtra("text");
            if (text == null || text.trim().isEmpty() || text.getBytes(StandardCharsets.UTF_8).length > 65536) return null;
            // An older signed peer can return text but cannot attest which model answered.
            if (!data.hasExtra("modelId") && !data.hasExtra("outputTokens") && !data.hasExtra("engine"))
                return data.hasExtra("generationReview") ? null : new ManimaniReceipt(text, null);
            String model = data.getStringExtra("modelId");
            int tokens = data.getIntExtra("outputTokens", -1);
            if (model == null || !model.matches("[a-z0-9][a-z0-9._-]{0,63}") || tokens < 0 || tokens > 256 ||
                    !"llama.cpp".equals(data.getStringExtra("engine"))) return null;
            return reviewed(text, new JSONObject().put("outcome", "generated").put("model", model)
                .put("engine", "llama.cpp").put("tokens", tokens), data, false);
        } catch (Exception malformed) { return null; }
    }

    // Old relays omit this observation. Never recover it from a token count,
    // a model answer or the ambiguous "cancelled" result.
    private static ManimaniReceipt reviewed(String text, JSONObject details, Intent data, boolean cancellable)
            throws org.json.JSONException {
        if (data.hasExtra("generationReview")) {
            String review = data.getStringExtra("generationReview");
            if (!"approved".equals(review) && !(cancellable && "declined".equals(review))) return null;
            details.put("generationReview", review);
        }
        return new ManimaniReceipt(text, details);
    }
}
