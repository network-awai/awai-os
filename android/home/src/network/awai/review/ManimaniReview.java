package network.awai.review;

import android.graphics.Typeface;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.style.StyleSpan;
import android.util.JsonReader;
import android.util.JsonToken;
import java.io.IOException;
import java.io.StringReader;

/** Local presentation only. Never pass the review back to the model or use it to authorize an action. */
public final class ManimaniReview {
    private ManimaniReview() {}
    private static final String INTRO = "あなたは営の Manimani です。端末での操作や実行結果を推測せず、次の質問に答えてください。\n";

    public static CharSequence home(String input, boolean citation) {
        return message(input, input, citation);
    }

    /** Only for the trusted Itonami text caller. Other callers retain their own privacy rules. */
    public static CharSequence model(String prompt) {
        return message(prompt, prompt.startsWith(INTRO) ? prompt.substring(INTRO.length()) : "", null);
    }

    private static CharSequence message(String full, String input, Boolean citation) {
        SpannableStringBuilder body = new SpannableStringBuilder();
        if (!Boolean.FALSE.equals(citation)) {
            for (int i=0; i<ManimaniTemplates.QUOTES.length; i++) {
                String prefix=ManimaniTemplates.QUOTES[i];
                if (!input.startsWith(prefix)) continue;
                String question=quotedQuestion(input.substring(prefix.length()),i+1);
                if (question!=null) {
                    heading(body,"引用への質問");
                    body.append(question).append("\n\n今回選んだ引用 ").append(String.valueOf(i+1))
                        .append(" 件を使います。回答から操作は実行しません。\n\n");
                }
                break;
            }
        }
        if (!Boolean.TRUE.equals(citation)) {
            for (String[] pair:ManimaniTemplates.BOUNDS) {
                int end=input.length()-pair[1].length();
                if (!input.startsWith(pair[0]) || !input.endsWith(pair[1]) || end<=pair[0].length()) continue;
                String question=input.substring(pair[0].length(),end);
                heading(body,"今回の依頼");
                body.append(question).append("\n\n");
                if (question.contains("TargetApp") && (question.contains("スクロール") || pair[0].equals(ManimaniTemplates.DESTINATION_PREFIX)))
                    body.append("TargetApp はアプリの仮名です。スクロール前に Home で対象を確認できます。\n\n");
                break;
            }
            for (String agenda:ManimaniTemplates.AGENDA) {
                if (!input.equals(agenda)) continue;
                heading(body,"予定の調整案");
                body.append("候補の比較に予定名や日時は使いません。予定は変更しません。\n\n");
                break;
            }
        }
        body.append("今回だけ端末内で生成します。外部への送信はありません。\n\n");
        heading(body,citation==null ? "モデルへの入力全文" : "営に渡す全文");
        return body.append(full);
    }

    private static void heading(SpannableStringBuilder text,String title) {
        text.append(title,new StyleSpan(Typeface.BOLD),Spanned.SPAN_EXCLUSIVE_EXCLUSIVE).append('\n');
    }

    // Match the complete shape and field order of contextBundle. A string in an
    // excerpt can itself contain JSON or "質問". Never pick it as the request.
    private static String quotedQuestion(String payload,int count) {
        try (JsonReader reader=new JsonReader(new StringReader(payload))) {
            reader.beginObject();
            String[] keys;
            switch (count) {
                case 1: keys=new String[]{"引用"}; break;
                case 2: keys=new String[]{"資料A","資料B"}; break;
                case 3: keys=new String[]{"資料A","資料B","資料C"}; break;
                default: return null;
            }
            for (String key:keys) {
                if (!key.equals(reader.nextName()) || reader.peek()!=JsonToken.STRING) return null;
                reader.skipValue();
            }
            if (!"質問".equals(reader.nextName()) || reader.peek()!=JsonToken.STRING) return null;
            String question=reader.nextString();
            reader.endObject();
            return reader.peek()==JsonToken.END_DOCUMENT && !question.trim().isEmpty() ? question : null;
        } catch (IOException | IllegalStateException malformed) {
            return null; // Unknown versions and malformed inputs still display the full text.
        }
    }
}
