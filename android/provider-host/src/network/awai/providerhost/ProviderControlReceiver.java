package network.awai.providerhost;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Non-exported host-local control.  It forwards lifecycle actions and makes no protocol decision. */
public final class ProviderControlReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String action = intent == null ? null : intent.getAction();
        if (ProviderForegroundService.ACTION_PAUSE.equals(action)
                || ProviderForegroundService.ACTION_WITHDRAW.equals(action)
                || ProviderForegroundService.ACTION_STOP.equals(action)) {
            context.startService(new Intent(context, ProviderForegroundService.class).setAction(action));
        }
    }
}
