package network.awai.providerhost;

import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/**
 * Visible native consent surface.  The Offer button is the only path to requestOffer(); no file,
 * network message, model result, lifecycle callback or default can produce that tap.
 */
public final class ProviderConsentActivity extends Activity {
    private ProviderHostController controller;
    private TextView status;
    private String ticket;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        root.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("Offer this device for owner-internal compute");
        title.setTextSize(20);
        root.addView(title);

        TextView disclosure = new TextView(this);
        disclosure.setText("This host can poll " + ProviderHostConfig.MAILBOX_ORIGIN
                + " only after you choose Offer. It sends sealed protocol data through the local "
                + "provider bridge. Pause and Withdraw stop foreground polling.");
        disclosure.setPadding(0, pad / 2, 0, pad);
        root.addView(disclosure);

        status = new TextView(this);
        root.addView(status);

        Button offer = new Button(this);
        offer.setText("Offer");
        offer.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { offerChosen(); }
        });
        root.addView(offer);

        Button pause = new Button(this);
        pause.setText("Pause");
        pause.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { pauseChosen(); }
        });
        root.addView(pause);

        Button withdraw = new Button(this);
        withdraw.setText("Withdraw");
        withdraw.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) { withdrawChosen(); }
        });
        root.addView(withdraw);

        ScrollView scroll = new ScrollView(this);
        scroll.addView(root);
        setContentView(scroll);
    }

    @Override
    protected void onResume() {
        super.onResume();
        try {
            controller = ProviderHostRegistry.require();
            ProviderHostPorts.ConsentView view = controller.visibleConsent();
            ticket = view.ticket;
            status.setText(view.origin + " / " + view.topic + " / expires " + view.expiry);
        } catch (RuntimeException missing) {
            controller = null;
            ticket = null;
            status.setText("Provider host is not configured.");
        }
    }

    private void offerChosen() {
        if (controller != null && ticket != null) controller.requestOffer(ticket);
    }
    private void pauseChosen() { if (controller != null) controller.pause(); }
    private void withdrawChosen() { if (controller != null) controller.withdraw(); }
}
