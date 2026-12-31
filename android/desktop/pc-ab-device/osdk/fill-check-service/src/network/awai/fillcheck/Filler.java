package network.awai.fillcheck;

import android.app.assist.AssistStructure;
import android.os.CancellationSignal;
import android.service.autofill.AutofillService;
import android.service.autofill.Dataset;
import android.service.autofill.FillCallback;
import android.service.autofill.FillRequest;
import android.service.autofill.FillResponse;
import android.service.autofill.SaveCallback;
import android.service.autofill.SaveRequest;
import android.util.Log;
import android.util.Pair;
import android.view.View;
import android.view.ViewStructure;
import android.view.autofill.AutofillValue;
import android.widget.RemoteViews;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;
import org.json.JSONObject;

/**
 * Fills the forms of another app on a throwaway device with made-up values, and logs what it was told about each field.
 * It knows a field only by the type that the browser engine tells it, so a type that gets lost shows as an empty field.
 */
public final class Filler extends AutofillService {
    private static final Map<String, String> VALUES = new LinkedHashMap<>();
    static {
        String[][] known = {{"USERNAME", "zebra4999"}, {"EMAIL_ADDRESS", "zebra4999@example.com"}, {"PASSWORD", "made-up-4999"}, {"NAME_FULL", "Zebra Tester"},
            {"NAME_FIRST", "Zebra"}, {"NAME_LAST", "Tester"}, {"ADDRESS_HOME_STREET_ADDRESS", "1 Test Street"}, {"ADDRESS_HOME_LINE1", "1 Test Street"}, {"ADDRESS_HOME_LINE2", "Room 49"},
            {"ADDRESS_HOME_CITY", "Testville"}, {"ADDRESS_HOME_STATE", "NY"}, {"ADDRESS_HOME_ZIP", "10001"}, {"PHONE_HOME_WHOLE_NUMBER", "2125550100"}};
        for (String[] k : known) VALUES.put(k[0], k[1]);
    }

    private FillResponse.Builder response;
    private Dataset.Builder data;
    private int fields, filled;

    @Override public void onFillRequest(FillRequest request, CancellationSignal cancel, FillCallback callback) {
        AssistStructure structure = request.getFillContexts().get(request.getFillContexts().size() - 1).getStructure();
        data = new Dataset.Builder(row());
        fields = filled = 0;
        for (int i = 0; i < structure.getWindowNodeCount(); i++) walk(structure.getWindowNodeAt(i).getRootViewNode());
        Log.i("awai-fillcheck", "{\"fields\":" + fields + ",\"known\":" + filled + "}");
        response = new FillResponse.Builder();
        callback.onSuccess(filled == 0 ? null : response.addDataset(data.build()).build());
    }

    @Override public void onSaveRequest(SaveRequest request, SaveCallback callback) { callback.onSuccess(); }

    private RemoteViews row() {
        RemoteViews row = new RemoteViews(getPackageName(), android.R.layout.simple_list_item_1);
        row.setTextViewText(android.R.id.text1, "Fill 4999");
        return row;
    }

    private void walk(AssistStructure.ViewNode node) {
        ViewStructure.HtmlInfo html = node.getHtmlInfo();
        if (html != null && node.getAutofillId() != null && node.getAutofillType() == View.AUTOFILL_TYPE_TEXT) {
            fields++;
            Map<String, String> told = new LinkedHashMap<>();
            if (html.getAttributes() != null) for (Pair<String, String> a : html.getAttributes()) told.put(a.first, a.second);
            told.put("autofillHints", Arrays.toString(node.getAutofillHints()));
            // The engine's final word first, then the answer of its server, then what it worked out on the device.
            String value = null;
            for (String key : new String[] {"computed-autofill-hints", "crowdsourcing-autofill-hints", "ua-autofill-hints"}) {
                if (value == null && told.get(key) != null) value = VALUES.get(told.get(key));
            }
            told.put("filled", value == null ? "no" : "yes");
            if (value != null) { filled++; data.setValue(node.getAutofillId(), AutofillValue.forText(value)); }
            Log.i("awai-fillcheck", new JSONObject(told).toString());
        }
        for (int i = 0; i < node.getChildCount(); i++) walk(node.getChildAt(i));
    }
}
