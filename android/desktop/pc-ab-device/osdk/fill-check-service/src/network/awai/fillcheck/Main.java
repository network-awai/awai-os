package network.awai.fillcheck;

import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;

/** Only there so that the package can be installed and started like an app. */
public final class Main extends Activity {
    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        TextView text = new TextView(this);
        text.setText("fillcheck");
        setContentView(text);
    }
}
