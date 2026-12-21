/*
 * AWAI-4349 item 1328 / AWAI-4581: pure-Java pairing session state machine.
 *
 * Root cause of pairEndpointPresent=false on 7735HS (1796450145):
 * AgentAccessActivity previously reset mPairingPort = 0 unconditionally whenever
 * WIRELESS_STATUS_PAIRING_CODE arrived. If WIRELESS_STATUS_CONNECTED (carrying the
 * pairing port) arrived before WIRELESS_STATUS_PAIRING_CODE, or if a duplicate
 * PAIRING_CODE broadcast arrived for the same session, the valid pairing port was
 * wiped to 0 and pairingLines() never emitted the pairing address or `adb pair` line.
 *
 * Fix: only reset port when the pairing code actually changes to a different code,
 * and never let an invalid port (<= 0 or > 65535) overwrite a valid port.
 *
 * No Android framework imports so plain javac/java unit tests cover every ordering.
 */
package network.awai.agentaccess;

import java.util.ArrayList;
import java.util.List;

final class PairingSessionState {
    enum Note {
        NONE,
        PAIRED,
        FAILED,
        UNAVAILABLE
    }

    static final class Labels {
        final String pairingStarting;
        final String pairingAddressTemplate;
        final String connectAddressTemplate;
        final String pairLineTemplate;
        final String connectLineTemplate;

        Labels(
                String pairingStarting,
                String pairingAddressTemplate,
                String connectAddressTemplate,
                String pairLineTemplate,
                String connectLineTemplate) {
            this.pairingStarting = pairingStarting;
            this.pairingAddressTemplate = pairingAddressTemplate;
            this.connectAddressTemplate = connectAddressTemplate;
            this.pairLineTemplate = pairLineTemplate;
            this.connectLineTemplate = connectLineTemplate;
        }
    }

    private String mCode;
    private int mPort;
    private boolean mActive;
    private boolean mWanted;
    private Note mNote = Note.NONE;

    String code() {
        return mCode;
    }

    int port() {
        return mPort;
    }

    boolean active() {
        return mActive;
    }

    boolean wanted() {
        return mWanted;
    }

    Note note() {
        return mNote;
    }

    void setNote(Note note) {
        mNote = note == null ? Note.NONE : note;
    }

    void setWanted(boolean wanted) {
        mWanted = wanted;
    }

    void setActive(boolean active) {
        mActive = active;
    }

    /** Clears transient pairing state when starting a fresh session request. */
    void requestPairing() {
        clearPairing();
        mWanted = true;
    }

    /** Clears code, port, and active flag (does not touch wanted or note). */
    void clearPairing() {
        mActive = false;
        mCode = null;
        mPort = 0;
    }

    /**
     * Handles WIRELESS_STATUS_PAIRING_CODE.
     * Only clears mPort when transitioning from one non-null code to a different code,
     * preserving a port delivered before the code or across duplicate code broadcasts.
     */
    void onPairingCode(String newCode) {
        if (newCode == null || newCode.isEmpty()) {
            return;
        }
        if (mCode != null && !mCode.equals(newCode)) {
            mPort = 0;
        }
        mCode = newCode;
        mActive = true;
        if (mNote != Note.PAIRED) {
            mNote = Note.NONE;
        }
    }

    /**
     * Handles WIRELESS_STATUS_CONNECTED on WIRELESS_DEBUG_PAIRING_RESULT_ACTION.
     * Accepts only valid TCP ports (1..65535); never lets 0 or invalid overwrite a valid port.
     */
    void onPairingPort(int newPort) {
        if (!isValidPort(newPort)) {
            return;
        }
        mPort = newPort;
        mActive = true;
    }

    void onPairingSuccess() {
        clearPairing();
        mNote = Note.PAIRED;
    }

    void onPairingFailedOrCancelled() {
        clearPairing();
        mNote = Note.FAILED;
    }

    void onDisconnected() {
        clearPairing();
    }

    static boolean isValidPort(int port) {
        return port >= 1 && port <= 65535;
    }

    static boolean isValidIpv4Host(String host) {
        if (host == null || host.isEmpty()) {
            return false;
        }
        String[] parts = host.split("\\.", -1);
        if (parts.length != 4) {
            return false;
        }
        for (String p : parts) {
            if (p.isEmpty() || p.length() > 3) {
                return false;
            }
            for (int i = 0; i < p.length(); i++) {
                char ch = p.charAt(i);
                if (ch < '0' || ch > '9') {
                    return false;
                }
            }
            int val = Integer.parseInt(p);
            if (val < 0 || val > 255) {
                return false;
            }
        }
        return true;
    }

    /**
     * Formats the lines below the pairing code using locale-independent template placeholders.
     * Both English ("%1$s") and Japanese templates work identically.
     */
    String formatPairingLines(String host, int connectPort, boolean waiting, Labels labels) {
        List<String> lines = new ArrayList<>();
        boolean hostValid = isValidIpv4Host(host);
        boolean ready = hostValid && mCode != null && isValidPort(mPort);
        boolean connectValid = hostValid && isValidPort(connectPort);
        if (ready) {
            lines.add(format1(labels.pairingAddressTemplate, host + ":" + mPort));
        } else if (mCode != null || waiting) {
            lines.add(labels.pairingStarting);
        }
        if (connectValid) {
            lines.add(format1(labels.connectAddressTemplate, host + ":" + connectPort));
        }
        if (ready) {
            lines.add("");
            lines.add(format2(labels.pairLineTemplate, host + ":" + mPort, mCode));
            if (connectValid) {
                lines.add(format1(labels.connectLineTemplate, host + ":" + connectPort));
            }
        }
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < lines.size(); i++) {
            if (i > 0) out.append('\n');
            out.append(lines.get(i));
        }
        return out.toString();
    }

    private static String format1(String template, String arg1) {
        return template.replace("%1$s", arg1);
    }

    private static String format2(String template, String arg1, String arg2) {
        return template.replace("%1$s", arg1).replace("%2$s", arg2);
    }
}
