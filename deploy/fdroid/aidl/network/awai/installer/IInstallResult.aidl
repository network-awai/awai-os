package network.awai.installer;

/** Reports the final state of one update admitted by the installer. */
oneway interface IInstallResult {
    void onFinished(long requestId, int result);
}
