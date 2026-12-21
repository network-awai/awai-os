package network.awai.home;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/** Stateless search of authenticated snapshots. No file bodies, document
 * contents, app data, command history or watcher state enter the results. */
final class SavedMatches {
    private static final int PAGE = 12;
    private final JSONArray rows = new JSONArray();
    private final String needle;
    private final int offset;
    private int count;

    private SavedMatches(String term, int page) {
        needle = normalize(term).toLowerCase(Locale.ROOT);
        offset = page * PAGE;
    }
    private static String normalize(String text) {
        return Normalizer.normalize(text, Normalizer.Form.NFKC);
    }

    static String search(JSONObject entries, String query, int page, String open) throws Exception {
        if (query == null || query.length() > 120 || normalize(query).trim().isEmpty() ||
            page < 0 || page > 100000 || open == null || open.length() > 1048576) return null;
        JSONArray ids = new JSONArray(open);
        Set<String> skip = new HashSet<>();
        for (int i=0; i<ids.length(); i++) skip.add(ids.getString(i));
        ArrayList<String> keys = new ArrayList<>();
        for (java.util.Iterator<String> i=entries.keys(); i.hasNext();) {
            String id=i.next();
            if (!skip.contains(id)) keys.add(id);
        }
        keys.sort(Comparator.<String>comparingLong(id -> entries.optJSONObject(id).optLong("savedAt"))
            .reversed().thenComparing(Comparator.naturalOrder()));
        SavedMatches found = new SavedMatches(query, page);
        for (String id : keys) {
            if (Thread.currentThread().isInterrupted()) return null;
            JSONObject entry=entries.getJSONObject(id), content=entry.getJSONObject("content");
            String revision=entry.getString("revision"), title=content.getString("title");
            if (content.getInt("version")!=1 || title.length()>256) continue;
            found.match(id,revision,title,"title",0,title);
            JSONArray turns=content.getJSONArray("turns");
            for (int i=turns.length()-1; i>=0; i--) {
                JSONObject t=turns.getJSONObject(i);
                String kind=t.getString("by");
                if ("me".equals(kind) || "assistant".equals(kind))
                    found.match(id,revision,title,kind,i+1,t.getString("text"));
            }
            JSONArray assets=content.getJSONArray("assets");
            for (int i=assets.length()-1; i>=0; i--) {
                JSONObject a=assets.getJSONObject(i);
                String kind=a.getString("kind");
                if ("browser".equals(kind) || "file".equals(kind))
                    found.match(id,revision,title,kind,i+1,a.getString("title"));
            }
        }
        return new JSONObject().put("page",page).put("count",found.count).put("rows",found.rows).toString();
    }

    private void match(String id,String revision,String title,String kind,int ordinal,String value) throws Exception {
        String normalized=normalize(value), folded=normalized.toLowerCase(Locale.ROOT);
        int at=folded.indexOf(needle);
        if (at<0 || count++ < offset || rows.length()>=PAGE) return;
        int end=at+needle.length();
        String text=folded.length()==normalized.length()?normalized:folded;
        int left=Math.max(at-16,0), right=Math.min(end+32,text.length());
        if (left>0 && Character.isLowSurrogate(text.charAt(left))) left--;
        if (right<text.length() && Character.isLowSurrogate(text.charAt(right))) right++;
        rows.put(new JSONObject().put("savedId",id).put("revision",revision)
            .put("title",title).put("kind",kind).put("ordinal",ordinal)
            .put("before",(left>0?"…":"")+text.substring(left,at)).put("match",text.substring(at,end))
            .put("after",text.substring(end,right)+(right<text.length()?"…":"")));
    }
}
