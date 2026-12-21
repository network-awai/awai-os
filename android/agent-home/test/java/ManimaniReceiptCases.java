package network.awai.home;

import android.app.Activity;
import android.content.Intent;

/** Run on Android with the production decoder, using only synthetic Intents. */
public final class ManimaniReceiptCases {
    public static String callback(String id, int result, Intent data) {
        ManimaniReceipt r=ManimaniReceipt.decode(id,result,data);
        if (r==null) throw new AssertionError("no receipt");
        return org.json.JSONObject.quote(id)+","+(r.text==null?"null":org.json.JSONObject.quote(r.text))+","+r.details;
    }
    public static void verify(String id) throws Exception {
        Intent ok=new Intent("awai.manimani.reply.v1").putExtra("requestId",id).putExtra("text","Hello");
        if (ManimaniReceipt.decode(id,Activity.RESULT_OK,ok).details!=null) throw new AssertionError("legacy");
        if (ManimaniReceipt.decode(id,Activity.RESULT_OK,new Intent(ok).putExtra("generationReview","approved"))!=null)
            throw new AssertionError("partial reply");
        ok.putExtra("modelId","qwen3-0.6b-q8_0").putExtra("engine","llama.cpp").putExtra("outputTokens",256);
        if (ManimaniReceipt.decode(id,Activity.RESULT_OK,ok).details.getInt("tokens")!=256)
            throw new AssertionError("tokens");
        if (!"approved".equals(ManimaniReceipt.decode(id,Activity.RESULT_OK,
                new Intent(ok).putExtra("generationReview","approved")).details.getString("generationReview")) ||
            ManimaniReceipt.decode(id,Activity.RESULT_OK,ok).details.has("generationReview") ||
            ManimaniReceipt.decode(id,Activity.RESULT_OK,new Intent(ok).putExtra("generationReview","declined"))!=null ||
            ManimaniReceipt.decode(id,Activity.RESULT_OK,new Intent(ok).putExtra("generationReview","invalid"))!=null)
            throw new AssertionError("invalid generation review");
        if (ManimaniReceipt.decode("other",Activity.RESULT_OK,ok)!=null ||
            ManimaniReceipt.decode(id,Activity.RESULT_CANCELED,ok)!=null) throw new AssertionError("stale");
        for (Intent invalid:new Intent[]{new Intent(ok).putExtra("modelId","bad id"),
                new Intent(ok).putExtra("engine","remote"),new Intent(ok).putExtra("outputTokens",257)})
            if (ManimaniReceipt.decode(id,Activity.RESULT_OK,invalid)!=null) throw new AssertionError("malformed");
        Intent fail=new Intent("awai.manimani.failure.v1").putExtra("requestId",id).putExtra("reason","busy")
            .putExtra("text","OPEN Example");
        ManimaniReceipt r=ManimaniReceipt.decode(id,Activity.RESULT_CANCELED,fail);
        for (String decision:new String[]{"declined","approved"}) {
            Intent cancel=new Intent(fail).putExtra("reason","cancelled").putExtra("generationReview",decision);
            if (!decision.equals(ManimaniReceipt.decode(id,Activity.RESULT_CANCELED,cancel).details.getString("generationReview")))
                throw new AssertionError("review decision");
        }
        if (r.text!=null || !"busy".equals(r.details.getString("outcome")) ||
            ManimaniReceipt.decode(id,Activity.RESULT_OK,fail)!=null ||
            ManimaniReceipt.decode(id,Activity.RESULT_CANCELED,fail.putExtra("reason","private"))!=null)
            throw new AssertionError("unsafe failure");
    }
}
