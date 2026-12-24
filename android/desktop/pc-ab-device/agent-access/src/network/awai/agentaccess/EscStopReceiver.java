/*
 * AWAI-4477 / AWAI-4581: stop-only broadcast receiver for Esc x2 triggered by
 * network.itonami.app/.ScreenNavigationService (accessibility key-event filter).
 *
 * Safety invariants:
 *   - Strictly stop-only: never opens a lease, never extends a lease, never changes
 *     enrolled controller state, and does nothing when no ephemeral lease is active.
 *   - Calls AgentLease.revokeEphemeral() so any valid enrolled controller key stays
 *     preserved while ephemeral task keys are revoked with a hash-chained audit receipt.
 */
package network.awai.agentaccess;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Process;
import android.util.Log;

public class EscStopReceiver extends BroadcastReceiver {
    private static final String TAG = "AwaiAgentAccess";
    static final String ACTION_ESC_X2_STOP = EscStopPolicy.ACTION_ESC_X2_STOP;

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTION_ESC_X2_STOP.equals(intent.getAction())) {
            return;
        }
        if (!EscStopPolicy.isAuthorizedBroadcastSender(
                getSentFromPackage(), getSentFromUid(), Process.myUid())) {
            Log.w(TAG, "Refused unauthorized ESC_X2_STOP broadcast");
            return;
        }
        if (!AgentLease.active(context)) {
            return;
        }
        AgentLease.revokeEphemeral(context, EscStopPolicy.REASON_ESC_X2, EscStopPolicy.TRIGGER_ACCESSIBILITY);
    }
}
