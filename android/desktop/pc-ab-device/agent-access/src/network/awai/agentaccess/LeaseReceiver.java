/*
 * AWAI-4477: ends the agent lease when its alarm fires, and after any reboot.
 * Not exported; the alarm is this app's own PendingIntent and boot broadcasts come from the system.
 */
package network.awai.agentaccess;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class LeaseReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        String action = intent.getAction();
        if (AgentLease.ACTION_EXPIRE.equals(action)) {
            AgentLease.revoke(context, "expired");
        } else if (Intent.ACTION_LOCKED_BOOT_COMPLETED.equals(action)
                || Intent.ACTION_BOOT_COMPLETED.equals(action)) {
            // A lease never survives a reboot: the person who agreed may no longer be at the screen.
            if (AgentLease.marked(context)) AgentLease.revoke(context, "reboot");
        }
    }
}
