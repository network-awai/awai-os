package network.awai.home;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

// JVM only. Accept synthetic snapshots from the matching TypeScript runner.
public final class SavedMatchesCases {
    public static void main(String[] args) throws Exception {
        BufferedReader reader=new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8));
        String line;
        while ((line=reader.readLine())!=null) {
            JSONObject input=new JSONObject(line);
            System.out.println(SavedMatches.search(input.getJSONObject("entries"),input.getString("term"),
                input.getInt("page"),input.getJSONArray("exclude").toString()));
        }
    }
}
