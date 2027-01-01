package org.json;

import java.util.ArrayList;
import java.util.List;

public class JSONArray {
    final List<Object> values = new ArrayList<>();
    public int length() { return values.size(); }
    public JSONObject getJSONObject(int index) throws JSONException {
        if (values.get(index) instanceof JSONObject) return (JSONObject) values.get(index);
        throw new JSONException("not an object");
    }
}
