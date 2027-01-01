package org.json;

import java.util.HashMap;
import java.util.Map;

/** Reads the plain JSON of the lists: objects, arrays, strings without escapes, whole numbers, true, false and null. */
public class JSONObject {
    private final Map<String, Object> values = new HashMap<>();

    private JSONObject() {}

    public JSONObject(String text) throws JSONException {
        values.putAll(((JSONObject) new Reader(text).value()).values);
    }

    private Object get(String key) throws JSONException {
        Object value = values.get(key);
        if (value == null) throw new JSONException(key);
        return value;
    }

    public boolean has(String key) { return values.containsKey(key); }
    public boolean isNull(String key) { return values.get(key) == null; }
    public String getString(String key) throws JSONException { return get(key).toString(); }
    public long getLong(String key) throws JSONException { return Long.parseLong(getString(key)); }
    public boolean getBoolean(String key) throws JSONException {
        if (get(key) instanceof Boolean value) return value;
        throw new JSONException(key);
    }
    public JSONArray getJSONArray(String key) throws JSONException { return (JSONArray) get(key); }
    public JSONArray optJSONArray(String key) { return (JSONArray) values.get(key); }

    private static final class Reader {
        final String text;
        int at;

        Reader(String text) { this.text = text; }

        char next() {
            while (Character.isWhitespace(text.charAt(at))) at++;
            return text.charAt(at);
        }

        Object value() throws JSONException {
            char first = next();
            if (first == '{') {
                JSONObject object = new JSONObject();
                for (at++; next() != '}'; ) {
                    if (next() == ',') at++;
                    String key = (String) value();
                    if (next() != ':') throw new JSONException("colon");
                    at++;
                    object.values.put(key, value());
                }
                at++;
                return object;
            }
            if (first == '[') {
                JSONArray array = new JSONArray();
                for (at++; next() != ']'; ) {
                    if (next() == ',') at++;
                    array.values.add(value());
                }
                at++;
                return array;
            }
            int start = at;
            if (first == '"') {
                at = text.indexOf('"', start + 1) + 1;
                return text.substring(start + 1, at - 1);
            }
            while (at < text.length() && Character.isLetterOrDigit(text.charAt(at))) at++;
            String word = text.substring(start, at);
            if (word.equals("true") || word.equals("false")) return Boolean.valueOf(word);
            return word.equals("null") ? null : Long.valueOf(word);
        }
    }
}
