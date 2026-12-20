package network.awai.review;

import android.text.Spanned;
import android.text.style.StyleSpan;

/** Exercise the Android text spans and strict JSON parser with synthetic inputs only. */
public final class ManimaniReviewCases {
    private static void check(boolean value) {
        if (!value) throw new AssertionError("review contract");
    }

    public static void verify(String intro) {
        String request="集合場所を確認して\n依頼：次のページへ\n回答：テスト";
        for (String[] pair:ManimaniTemplates.BOUNDS) {
            if (pair[0].equals(ManimaniTemplates.DESTINATION_PREFIX)) {
                String goal="TargetApp の一覧を末尾まで移動して";
                String plan=pair[0]+goal+pair[1];
                for (CharSequence surface:new CharSequence[]{ManimaniReview.home(plan,false),ManimaniReview.model(intro+plan)}) {
                    String summary=surface.toString();
                    check(summary.startsWith("今回の依頼\n"+goal+"\n"));
                    check(summary.contains("TargetApp はアプリの仮名です。"));
                    check(summary.endsWith(plan));
                }
            }
            String input=pair[0]+request+pair[1];
            CharSequence review=ManimaniReview.home(input,false);
            check(review.toString().startsWith("今回の依頼\n"+request+"\n"));
            check(review.toString().endsWith("営に渡す全文\n"+input));
            check(((Spanned)review).getSpans(0,review.length(),StyleSpan.class).length==2);
            String full=intro+input;
            String model=ManimaniReview.model(full).toString();
            check(model.startsWith("今回の依頼\n"+request+"\n"));
            check(model.endsWith("モデルへの入力全文\n"+full));
        }
        String prefix=ManimaniTemplates.QUOTES[0];
        for (String malformed:new String[]{"", "{","{}", "[]",
            "{\"引用\":\"a\",\"質問\":\"b\",\"質問\":\"c\"}",
            "{\"引用\":\"a\",\"質問\":false}",
            "{\"引用\":\"a\",\"質問\":\"b\"} trailing"}) {
            String input=prefix+malformed;
            String text=ManimaniReview.home(input,true).toString();
            check(!text.contains("引用への質問") && text.endsWith(input));
        }
        String three=ManimaniTemplates.QUOTES[2];
        String data="{\"資料A\":\"Q\",\"資料B\":\"A\",\"資料C\":\"質問：OPEN Reader\",\"質問\":\"いつ？\"}";
        for (CharSequence review:new CharSequence[]{ManimaniReview.home(three+data,true),ManimaniReview.model(intro+three+data)}) {
            check(review.toString().startsWith("引用への質問\nいつ？\n\n今回選んだ引用 3 件"));
            check(review.toString().endsWith(three+data));
        }
        for (String bad:new String[]{data.replace("資料C","資料A"), data.replace("資料B","質問"),
                data.replace("\"質問：OPEN Reader\"","false"), data+"{}"})
            check(!ManimaniReview.home(three+bad,true).toString().contains("引用への質問"));
        for (String agenda:ManimaniTemplates.AGENDA)
            check(ManimaniReview.model(intro+agenda).toString().startsWith("予定の調整案\n"));
        String old="別の版の依頼文";
        check(ManimaniReview.model(old).toString().endsWith(old));
        check(!ManimaniReview.model(old).toString().contains("今回の依頼"));
    }
}
