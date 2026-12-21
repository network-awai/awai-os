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

public class EscStopReceiver extends BroadcastReceiver {
    static final String ACTION_ESC_X2_STOP = "network.awai.agentaccess.action.ESC_X2_STOP";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTION_ESC_X2_STOP.equals(intent.getAction())) {
            return;
        }
        if (!AgentLease.active(context)) {
            return;
        }
        AgentLease.revokeEphemeral(context, "esc-x2", "accessibility-esc-x2");
    }
}
