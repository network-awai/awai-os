# A user file after a hard power cut (AWAI-3065)

25 December 2026, `gad`. Factory RC 1796450148 (raw SHA-256 `3b59ad9a…63ee`) in QEMU with OVMF Secure Boot, a TPM of its own and the repaired
loader of [AWAI-4308](../awai-4308-20261225/README.md), signed with a key made for the run. **A VM result. No PC was started.**

1. First setup was completed by hand in the VM and a PIN was set.
2. Two screenshots were saved, and the Files app showed them ([before](before-cut.png)).
3. QEMU was killed (`SIGKILL`) about a minute later. Android was not told to stop.
4. The next start asked for the PIN: "PIN is required after device restarts" ([screen](pin.png)).
5. A wrong PIN was refused ([screen](wrong.png)). The right one opened the device.
6. Both files were there with the same names, sizes and times ([after](after-cut.png)), and the one that was opened showed its picture.

The user's files are encrypted (`ro.crypto.state=encrypted`, `ro.crypto.type=file`), before and after the cut.

Not covered:
- A cut that loses writes the disk had already confirmed. Killing QEMU keeps every write the guest had finished.
- A cut during a write. The files were about a minute old.
- A real PC with its own TPM and SSD.
