# Correction to the comparison of 1796452002 with RC 149 (AWAI-4878, 2026-12-30)

The README gave each different file one cause, partly from its path. Two of those causes were wrong, and three
explanations. `compare-target-files` now reads the cause from the two versions of a file. The comparison ran again on
the same two target-files. The files are the same: 8,099 equal, 19 only in the full build, 4,649 different.

## Wrong in the README

| File | README | Correct |
| --- | --- | --- |
| `VENDOR/build.prop` | build number or date | Source difference. Only the RC has `ro.surface_flinger.enable_frame_rate_override=false`; awai-os removes it (AWAI-3586) |
| `SYSTEM/product/etc/build.prop` | build number or date | Source difference. Only the RC has `ro.lineagelegal.url` (AWAI-3563). Only the full build has `remote_provisioning.hostname=`, `remote_provisioning.strongbox.rkp_only=0`, `remote_provisioning.tee.rkp_only=0` (AWAI-4345) and `ro.product.bootanim.file=awai-bootanimation.zip` |
| `empty_erofs.img` | not reproducible | The mode of its root folder, 0700 in the RC and 0755 in the full build. It comes from the umask of the build |
| `bootanimation.zip` | not reproducible | Only the dates inside the PNG files differ |
| Vendor SELinux files and `vendor_cmdline` | newer source | Order and comments only. The rules, the entries and the kernel arguments are equal |

## New totals

| Cause | Files |
| --- | ---: |
| Kernel build path and date: the kernel and 4,341 modules | 4,342 |
| Signing key | 194 |
| Made from other files compared here: 7 images, 31 fs-verity files, 7 others | 45 |
| Not reproducible: 32 dex2oat files, 5 libraries with another build ID, `dmabufIter.bpf`, `com.android.virt.apex` | 39 |
| **Source difference** | **9** |
| Build number or date | 7 |
| Order or comments only | 7 |
| List of files or projects | 4 |
| Written when an OTA is made | 1 |
| Build environment | 1 |
| Not classified | 0 |

The nine files with a source difference are the two property files above, the framework defaults overlay, Agent Access
with its permission file, the setup wizard, Settings, `libgralloc_gm.so` and the APEX that holds it. All of them come
from changes that awai-os has and the RC lacks, as the README says. The README counted 15: the compiled files of
Settings now count as made from Settings, and the SELinux files and the kernel arguments are no source difference.

For the modules the check is now stricter. Code, symbols, data and the target of every relocation are equal once the
source path and the times are left out. The code of the kernel image itself is still not compared.

[`correction-20261230.json`](correction-20261230.json) lists every file except the modules, with what differs in it.
The full record stays on gad.
