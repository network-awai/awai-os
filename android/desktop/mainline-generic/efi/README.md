# Generic x86_64 EFI verified A/B handoff

Stage the adapter in a clean, private copy of retained GBL overlay
`f0b55183f5bff06ebe0d7b6877ef35c4d35c91a5`. That revision contains E2's
Boot Services registrar, whole-disk GPT reader and EFI protocol tables
on top of GBL's `5faf20c56ea31105be0e40dbc0c860d0e20e5ed2`.

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action stage-pinned-gbl \
  --param gblCheckout=/abs/gbl
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
node android/desktop/pc-ab-device/osdk/gates.mts plan efi-check-host -- "$GBL_CHECKOUT" "$RUSTC" "$TASK_OUTPUT"
# then: node android/desktop/pc-ab-device/osdk/gates.mts run efi-check-host --receipt <receiptDigest from plan> -- <the same arguments>
```

On the factory host these steps, the product build and the VM boot test run as
`gbl-build`, `vm-sign` and `vm-boot-test` operations of the `awai-7735hs-fleet`
ontology (`android/desktop/pc-ab-device/osdk/fleet-ops.mts`, AWAI-4373), under
the bot-execution gate and with every result recorded as an OSDK action.

Staging refuses local changes, including files outside the adapter patch. Use
a fresh checkout for retries so a complete link starts from the same source.

The reference stage supplies `linked-backend-none.c` as the linked profile.
It denies registration before it can publish either EFI protocol. To stage an
approved product backend, provide its C source and independently pinned hash
as the two additional arguments to `stage_pinned_gbl.py`. Record the emitted
backend mode and SHA-256 with the EFI build. Hash matching verifies the selected
source, while product qualification verifies the backend's behavior.

For a qualified 7735HS disk, render the linked profile before signing the EFI.
The reviewed qualification JSON supplies `device`, `logicalSectorBytes`,
`diskGuid`, the `persist` and `bootState` objects (each containing `guid`,
`firstLba` and inclusive `lastLba`), `writerFencingEvidenceSha256`,
`durableFlushEvidenceSha256`, `nvPlanSha256` and `factorySeedSha256`. The
evidence digests refer to the reviewed results for the exact device and GPT.
The build operator pins the complete qualification JSON after reviewing those
results.

```sh
node ../../pc-ab-device/osdk/sign-publish.mts validate --action script --spec render-product-profile -- \
    --qualification "$QUALIFICATION" \
    --qualification-sha256 "$QUALIFICATION_SHA256" \
    --nv-plan "$NV_PLAN" --vbmeta-info "$VERIFIED_VBMETA_INFO" \
    --factory-seed "$FACTORY_BOOT_STATE_SEED" --output "$PRODUCT_PROFILE_C"
node ../../pc-ab-device/osdk/sign-publish.mts execute --run "$RUN_ID" --receipt "$RECEIPT"
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action stage-pinned-gbl \
  --param gblCheckout=/abs/gbl \
  --param profile=/abs/product-profile.c \
  --param profileSha256=PRODUCT_PROFILE_SHA256
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

Record the generated C digest before staging. Use the collision-checked TPM
allocation plan here. Measure the signed EFI on the device to derive its PCR
policy after building it. The profile extracts the startup environment from
the same state image the factory assembler installs, so a separately generated
GRUB environment cannot get out of sync with the binary.

On x86_64 the firmware's loaded-image handle identifies the source ESP.
The EFI matches its GPT Hard Drive device-path node to a unique whole-media
device and checks the partition GUID and geometry against that device's GPT
before product registration. Other attached media are excluded from GPT
discovery and Android boot.

The product backend binds its tables and policy to the same whole-media EFI
handle. The linked registration builds the persist binding from the same GPT
entry already validated by GBL. GBL requires Linux filesystem data partitions
for both boot slots, persist and the shared boot-state partition. The state
backend must prove durable
atomic updates and fencing of direct legacy writers. The protected NV policy
must also prove current provisioning and access for each AVB rollback index.

After libavb succeeds on a locked, green, non-recovery boot, the x64 Android
loader emits the selected root boot and persist UUIDs and the generated
libavb digest fields. The verified vendor ramdisk carries the Generic A/B
fstab suffix. Before loading a normal Android slot, EFI reads the shared
active-slot state, records one pending boot attempt and sets the selected
current slot in the same transaction. Once retries are exhausted, it can
select the other eligible slot if automatic switching is enabled and the
persisted Virtual A/B state permits it. During a merge, EFI stays on the
current slot and refuses explicit slot switches. The snapshotted state
permits switching before merging starts, consistent with the
[AOSP Virtual A/B bootloader guidance](https://source.android.com/docs/core/ota/virtual_ab/implement).
Recovery
and Fastboot queries do not consume attempts. The route uses the normal boot ABI in
[the Android integration](../ab/README.md#protected-v3-boot-opt-in). Ramboot and post-verification
firmware boot parameter overrides are refused for this profile.

The host tests exercise the linked provider's refusal without a backend and
the bootconfig writer with controlled inputs. Qualification additionally
requires the complete pinned x86_64 product ELF/EFI build, an owner-approved
protected NV index policy and state writer, and device readback of the
firmware trust anchor, verified AVB slot, and signed recovery. The EFI
signature, AVB public key and Android OTA signing certificate have separate
trust roles.

The linked Generic 7735HS backend must expose the approved product AVB
key in libavb RSA4096 format. Registration compares the backend key
byte-for-byte with the checked-in public trust anchor before initializing
either protocol table. The reference backend still refuses registration.

## Early local display on x64

The staging script includes the framebuffer handoff in the normal signed EFI
build. Before releasing firmware boot services, the x64 bzImage path copies
a supported GOP framebuffer into Linux boot parameters. The
`AWAI_EFI_KERNEL_CONSOLE` marker is an EFI observation. Only subsequent kernel
output proves that the kernel ran. Firmware without a supported linear
framebuffer continues through the existing boot path.

This path provides local output through HDMI or KVM. It leaves the Android
build's authenticated ADB controls in place and adds no remote service.
Verify EFI signature, TPM policy compatibility, and EFI and kernel output
on each physical PC class before recording device acceptance.

## Read-only TPM preflight

`tcg2-probe.c` is a standalone x86_64 EFI application. It displays the
firmware's Secure Boot variable and checks whether a TPM 2.0 responds to
`TPM2_GetCapability` through TCG2. It also reads the SHA-256 bank's
PCRs 4 and 7 in a single `TPM2_PCR_Read` snapshot. The read-only probe
keeps the result on the console until reboot.

Build with Clang, LLD and the headers from the pinned GBL checkout.

```sh
# compiles the three probe sources and GBL's boot-services shim with clang, then links BOOTX64.EFI with lld-link
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action build-tcg2-probe \
  --param gblCheckout=/abs/gbl \
  --param out=/abs/task-output
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

For an isolated QEMU check, put the resulting file in a disposable FAT
volume at `EFI/BOOT/BOOTX64.EFI`. With OVMF and a TPM 2.0 emulator, expect
`AWAI_EFI_TPM2=RESPONDED` and a manufacturer value. Without a TPM, expect
`AWAI_EFI_TPM2=UNAVAILABLE`. The Secure Boot probe also reads `SetupMode`.
It lists the TPM's allocated NV index handles with `TPM2_GetCapability`.
Use the list for index collision checks only when the output contains
`AWAI_EFI_TPM2_NV_INVENTORY=COMPLETE`. The probe reads no NV contents.
`SETUP` identifies unprovisioned firmware and `UNKNOWN` identifies missing
or inconsistent values. The linked provider only registers with enforcement
enabled. The actual image signature and firmware trust database remain
separate product checks. A TPM response verifies the transport only.
NV provisioning, policy and block-state transaction checks remain part
of the product backend.

The standalone probe marks PCRs as `AWAI_EFI_TPM2_PCR_SOURCE=DIAGNOSTIC`.
Use those values to verify the measurement path. For the rollback policy, use
the `LINKED_EFI` receipt with `AWAI_EFI_TPM2_PCR_READ=COMPLETE` from the exact
signed release EFI under Secure Boot enforcement. The linked EFI emits this
receipt when the backend is unavailable or publication fails after the TPM
transport is bound. Record the booted EFI SHA-256 and firmware trust
readback together with the receipt. [TPM2_PCR_Read](https://medias.cdn.trustedcomputinggroup.org/production/Trusted_Platform_Module_2_0_Library_Part_3_Commands_Version_184_pub_2337d80b91.pdf#page=178)
defines the bank and digest response.

Before allocating fresh NV indexes, export the complete probe output and the
`avbtool info_image` output for the independently verified main `vbmeta.img`.
Check that the proposed assignments cover the root and all chained rollback
locations and that every proposed TPM index is free on that machine:

```sh
node android/desktop/pc-ab-device/osdk/gates.mts plan check-nv-index-plan -- --device "$SHIPMENT_DEVICE_ID" \
  --inventory "$DEVICE_TPM_INVENTORY" --vbmeta-info "$VERIFIED_VBMETA_INFO" \
  --assign "0=$PROPOSED_ROOT_NV_INDEX" \
  --managed-verity-index "$PROPOSED_MANAGED_VERITY_NV_INDEX"
# then: node android/desktop/pc-ab-device/osdk/gates.mts run check-nv-index-plan --receipt <receiptDigest from plan> -- <the same arguments>
```

Supply another `--assign` for every chained location. Each AVB rollback index
stores eight bytes. The separate managed-verity index stores 33 bytes and
starts empty. The planner rejects collisions between the roles and with
occupied TPM handles. Keep the JSON result with both source files. Perform
approval and authorization-policy verification before defining any index.

To derive the firmware policy inputs from qualified measurements, add
`--approved-pcr-profile PATH --approved-pcr-profile-sha256 SHA256` to the same
command. The approved JSON profile contains `device`, `bank` (`sha256`) and
`pcrs` (PCR numbers mapped to lowercase hex digests). It includes the device's
boot-manager PCR 4 and Secure Boot policy PCR 7 measured before Android handoff.
The policy uses only those two. For a product profile that sets `bindGblEpoch`,
add `--pcr-policy 7+13`: the policy then uses PCR 7 and the GBL policy-epoch
PCR 13, and both must be in the approved profile.
The accompanying inventory must report `AWAI_EFI_SECURE_BOOT=ON`.

Keep the emitted PCR selection, composite PCR digest, initial NV attributes,
both command branch digests, and combined policy digest with the exact
bootloader and enrollment evidence. Policy preparation reads files only.
Keep the qualified profile external to the EFI binary so generating a
profile does not change the EFI image it describes.
The [TPM 2.0 PolicyPCR](https://trustedcomputinggroup.org/wp-content/uploads/TPM-Rev-2.0-Part-3-Commands-01.38.pdf#page=236)
and [PolicyOR](https://trustedcomputinggroup.org/wp-content/uploads/TPM-Rev-2.0-Part-3-Commands-01.38.pdf#page=233)
rules define the digest calculations.

The policy record also reports the root initial rollback value from the
verified factory vbmeta. For chained locations, obtain the initial values
from the associated verified vbmeta images.

The linked backend can attach to the enrolled product policy at normal
boot. It supplies the pinned AVB location 0 and managed-verity NV handles
and the minimum accepted root rollback value. The EFI computes the PCR 4/7
policy (PCR 7/13 with `bindGblEpoch`) from this boot and checks it against both pre-existing TPM public
areas. It verifies both measured writer commands and the rollback floor
before enabling the provider. This avoids embedding PCR values in the EFI
they measure. The attachment never creates or initializes NV indexes and
requires the existing product TPM provisioning and Secure Boot gates.
Chained rollback locations still use the existing explicit policy path.

The product profile can call `awai_efi_prepare_normal_backend` with
a static `awai_efi_normal_backend`, the enrolled index map and the
state-writer and flush qualification callbacks. This supplies the locked
UEFI policy, the release AVB public key, the shared state and the TPM
contexts. Rust GBL reads boot images on the same selected GPT disk, so this
profile does not require independent C partition readers. Only a green
AVB result with a valid digest and a complete kernel and ramdisk can
reach the handoff. Firmware does not accept an unlock, an arbitrary
AVB persistent value write or a firmware-initiated data reset through
this profile. The managed-verity value remains in its dedicated TPM index.

For first boot, the signed product profile may also pin the exact
1024-byte GRUB environment used by the factory seeder. The EFI uses
it only after normal attachment fails and after verifying generation 1
from the qualified A/B state partition on the selected disk. By default, both TPM NV handles must already be defined with the policy
derived from the measured EFI. A reviewed qualification may explicitly set
`defineFactoryIndexes` to let the factory path define absent handles from
that same policy, using the TPM owner hierarchy. It first checks both handles
and refuses a collision or a TPM authorization error. At least one handle
must be unwritten. The only initial values are the compiled root floor and an
empty managed-verity value. An exact replay can complete a partial definition
or write. An already initialized pair takes the normal read-only attachment
path.

The default policy binds PCR 4 and PCR 7, as in the shipped GBL; PCR 13 is never extended. PCR 4 holds
the digest of this EFI image, so a commissioned unit needs the migration below for any other EFI build. It also records the firmware's earlier boot attempts (for example PXE before the NVMe), so a
boot-order or boot-device change closes the indexes under this policy.

A qualification may set `bindGblEpoch` to bind PCR 7 and PCR 13 instead. Before it reads the policy PCRs, that EFI
extends PCR 13 once with SHA-256(`AWAI-GBL-TPM-POLICY-EPOCH:1`) and refuses with
`AWAI_EFI_REFUSED=GBL_MEASUREMENT` if PCR 13 then holds anything else. A boot-order change then no longer closes the
indexes. Indexes of one policy do not attach under the other: do not set `bindGblEpoch` for a unit that is already
commissioned under PCR 4/7 without the migration below.

Under either policy a refusal returns to firmware (`AWAI_EFI_RETURN_TO_FIRMWARE`), which tries its next boot option instead of restarting the
same image. See [tpm-pcr-binding-options.md](tpm-pcr-binding-options.md) (AWAI-4327, AWAI-4329).

### A unit is commissioned once

The EFI sets up the TPM indexes by itself only on a unit that firmware does not record as commissioned. The record is
the UEFI variable `AwaiTpmCommissioned` (nonvolatile, boot services only, so Android and any other operating system can
neither read nor delete it). The EFI writes it after commissioning, and when it attaches on a unit that has no record yet
(for example after the migration below). With the record present, or not readable, a unit whose indexes do not
attach refuses with `AWAI_EFI_REFUSED=ALREADY_COMMISSIONED`. Otherwise, deleting the indexes (the TPM owner
authorization is empty) and restoring the factory boot state would let the EFI commission again at its compiled floor.

Limits: a firmware NVRAM reset, or another EFI signed for the unit, can remove the record. If the record cannot be
written, the EFI prints `AWAI_EFI_TPM2_COMMISSION_RECORD=FAILED` and still boots. A TPM clear or a mainboard TPM
replacement on a commissioned unit now needs a service build: a reviewed qualification with `allowRecommission`. Do not
ship such a build: it removes this protection from any unit it starts.

### A recovery request does not stop the start (AWAI-4308)

This product has no recovery image: `vendor_boot` carries one platform ramdisk and `boot` the generic one. Android still
writes `boot-recovery` to `misc`, for "Erase all data" and also after a fatal error in init. Up to and including RC
1796450148 GBL refused that start and left the request there, so every later start was refused as well.

`recovery-request.patch` changes that. GBL drops the request before it chooses a slot:

- it zeroes the bootloader message, prints `AWAI_EFI_RECOVERY_REQUEST=REFUSED_AND_CLEARED` and starts normally. A failed
  write prints `REFUSED_NOT_CLEARED` and starts normally too; the next start drops the request again;
- Android sees `ro.boot.awai_recovery_request=refused` during that one start;
- nothing is erased. "Erase all data" still does not work on this product, but it no longer costs the unit;
- verification is unchanged. A wrong AVB key or a changed kernel is refused with or without a request, and the older
  refusal of a recovery start inside the verification step is still there.

VM results with a test key: [evidence](../../../../docs/evidence/awai-4308-20261225/README.md).

A unit that is already stopped, with an older GBL, needs its `misc` cleared: use the
[misc-only Recovery](../../pc-ab-device/lab/misc-recovery/README.md), which keeps user data. Its ISO is bound to one
unit and unsigned, so it starts only with Secure Boot disabled; turning Secure Boot off and on again is an owner decision
and must be back to the commissioned state before Android starts, because PCR 7 is in the TPM policy. The full Recovery
also zeroes `misc`, but erases user data. A commissioned unit takes the new GBL only through the measured replacement
below, because PCR 4 is in its TPM policy.

### A PC that restarts without end is stopped (AWAI-3612)

When dm-verity meets damage it cannot repair, it restarts the PC a few seconds after the kernel starts. A slot that has
once been marked good no longer uses up its tries, so the PC used to restart like this for ever and told nobody.

`start-guard.patch` lets the loader count (`start-guard.h` decides, `start-guard.c` talks to the firmware):

- A start that follows the one before within 300 seconds, loader to loader, is a quick restart. Five in a row are still
  a normal start. A start after a longer time begins again at zero.
- At the sixth, the loader tries the other slot once, if that slot can start and automatic switching is allowed. If Android
  marks it good, it is counted like any other slot. If it does not, the next quick restart stops the PC.
- Without another slot, or when no slot has a try left, the PC stops. The screen says in Japanese and English that
  Awai OS could not start, why, that nothing was erased, and what to do: Enter starts again, and if the screen comes back
  Awai OS has to be installed again. `AWAI_EFI_STOPPED=QUICK_RESTARTS` is printed.
- Enter gives the first slot new tries, deletes the count and restarts. The PC stays stopped until then.

Nothing is loosened: every start is verified as before, and the refusal of damaged data stays. The count is in the UEFI
variable `AwaiQuickStarts` (nonvolatile, boot services only). Without a readable count or a plausible clock the PC starts
normally, so a firmware fault cannot stop a sound PC. Someone who switches the PC off and on six times within five minutes
each also gets the other slot or the stop screen; Enter leads out of it.

`stop-message.h` is a picture of the text, because the loader has no Japanese font. `render-stop-message.mts` makes it.
The decision is checked by `check_host.py`. VM results with a test key: [evidence](../../../../docs/evidence/awai-3612-20261225/README.md).

## Measured EFI replacement

An already-enrolled PC rejects a direct EFI replacement when the measured
policy changes: under the default PCR 4/7 policy with any other EFI image, with
`bindGblEpoch` only with a new Secure Boot db or a new policy epoch. A unit
commissioned under PCR 4/7 also needs this path to change to PCR 7/13. A device-bound migration profile pins the predecessor
index pair and its preflighted NV policy digest. It also pins the Authenticode
SHA-256 hashes of every predecessor capable of booting with that older state.

Stage the new signed EFI and a separately verified recovery path before
updating the authenticated firmware `dbx`. The successor requires Secure
Boot enforcement and admission of all predecessor hashes to `dbx` even
after migration. Verify firmware rejects attempts to boot each predecessor
from both its internal and external media paths. An incomplete predecessor
inventory cannot qualify a production transition.

With firmware revocation in force, the successor reads both pinned TPM
indices, copies the exact rollback floor and managed-verity state to separate
indices tied to its current policy PCRs, and verifies attachment. The old
definitions and values are retained. A partial write may replay the same
inputs. An existing successor value is never lowered or replaced on retry.
Qualify the authenticated `dbx` append, boot selection after a power loss,
and recovery with Secure Boot active before deploying this path to a PC.

### Independent ESP recovery

`build-esp-recovery.py` takes the already signed successor EFI, its public
signing certificate, the enrolled NVMe EUI-64 and GPT ESP GUID, and each
revoked Authenticode SHA-256. It verifies the successor with `sbverify` before
embedding it in an unsigned standalone x86-64 EFI. Use the pinned GBL
`libefi_types` headers and its matching `clang` and `lld-link`. Sign the
result with the approved Secure Boot db key and place it at
`EFI/BOOT/BOOTX64.EFI` in a FAT16 El Torito EFI image.

Boot the optical media with Secure Boot enabled. After checking the required
dbx entries and matching the single enrolled internal NVMe ESP, the screen
prompts for R. This restores and reads back
`EFI/BOOT/AWAI-NVME-V4.EFI` and `EFI/BOOT/BOOTX64.EFI`. If a write is
interrupted, boot the same external media and repeat. A successful recovery
can be replayed without rewriting the verified files. The recovery itself
uses only the ESP, and the next internal boot performs the TPM migration.
The medium requires a readable ESP filesystem and its existing EFI/BOOT
directory.

## Isolated rollback NV authorization check

Run `check-tpm-nv-policy.py` with Python 3, `swtpm` and `swtpm_ioctl` from
a writable task-output directory. It starts a disposable TPM with local
sockets and derives a test policy with two PCR-bound command branches,
`NV_Write` and `NV_WriteLock`. It checks two authorized advances,
rejection of a password write, and failure to replay the approved PCR
digest after a PCR change. It verifies that the write lock takes effect
while the approved PCR value still matches. The rollback value persists
across a clear startup, which restores authorized writes for the new boot.

The fixture uses PCRs 4, 7 and 16 and an isolated NV index for reproducibility.
It compares the offline policy inputs with the real TPM trial-session results.
The enrolled-policy cases run for both product selections. They check that the
default (PCRs 4 and 7) ignores PCR 13 and closes on a PCR 4 change, that indexes
of one selection do not attach under the other, and for PCRs 7 and 13
that the PCR 13 epoch is measured once and accepted again in the same boot,
that a foreign PCR 13 value or a missing measurement keeps the indexes closed
and defines nothing, and that a changed PCR 4 still attaches and advances.
Before using the product backend, qualify the actual firmware PCRs,
NV identity and authority, and the firmware adapter's monotonic
compare-and-advance path.

The staged `tpm-nv-rollback.c` supplies the EFI provider's rollback
callbacks for configured SHA-256 PCR policies and provisioned eight-byte
NV locations. Each index requires `WRITE_STCLEAR` and the approved
`PolicyOR` digest and branch digests. Registration checks both policy
branches for the root and requested chained locations without writing them.
Updates reject stale expected values and decreases, and read back committed
values. The linked provider accepts a loaded-OS handoff only after GBL
reports a green AVB result with a canonical digest and the backend
acknowledges it. Each result replaces the prior result and a handoff consumes
it. The provider rereads the device lock and dm-verity state, locks all
configured indexes, and verifies each lock through `NV_ReadPublic` before
calling the backend. Failure in any of these checks or in the backend
handoff denies Android launch. The lock command and
startup behavior follow the [TPM 2.0 NV WriteLock specification](https://trustedcomputinggroup.org/wp-content/uploads/TPM-Rev-2.0-Part-3-Commands-01.38.pdf#page=391).

During authorized factory provisioning, the backend can supply
`rollback_initial_values` for all of the pre-defined indexes, bound to the
factory image and selected device. Before writing TPM state the EFI reads
generation 1 from the selected disk's shared state, checks the same pending-A
and disabled-B rules as the factory seed tool, and confirms the separate
persist binding. The adapter verifies the index policy and
attributes before the first write, reads back each initial value, and accepts
an exact retry after interrupted provisioning. An initialized index with a
different value or a locked index fails initialization. The ordinary boot path
leaves the provisioning fields empty and requires initialized indexes.

The product backend also supplies a separate 33-byte TPM NV index for
libavb's `avb.managed_verity_mode`. It uses the same measured writer and
write-lock policy, with one presence byte followed by the SHA-256 digest.
The factory path seeds an empty record. At boot, libavb can record a digest
after a dm-verity failure or clear it when the OS digest changes. Both this
index and the AVB rollback indexes are write-locked at Android handoff.
Keep the managed-verity index distinct from every AVB rollback location.
Its product NV assignment and policy must be included in the enrollment
record. Linked registration installs the TPM rollback and readiness callbacks
against the same context that owns the managed-verity index.

The same swtpm check compiles this adapter and exercises its transport
against the actual software TPM. The reference EFI build still uses the
backend that denies registration. The linked backend receives the live System Table and the Registrar
already bound to UEFI Boot Services and can bind the staged TCG2 transport with
`awai_tpm_nv_bind_tcg2`. Product integration still supplies the approved
PCR and NV configuration and the protected shared persistence backend.

## Physical NVMe flush probe

The probe exercises the normal EFI Block I/O adapter and the shared state
journal on a temporary, empty 16 KiB range outside every GPT partition. The
probe accepts one fixed, writable 512-byte disk whose primary and backup GPTs
agree. It verifies both CRCs before checking partition extents. A nonblank
scratch region is reusable only for readback of the same run marker.

Place `nvme-durability-profile.h` in the build output directory. Define
`AWAI_TEST_DISK_GUID_BYTES` in raw GPT byte order, `AWAI_DISK_LAST_LBA`,
`AWAI_SCRATCH_FIRST_LBA` (aligned to eight sectors) and a distinct
`AWAI_TEST_MARKER` string for the run. Take the disk GUID and unused extent
from the approved physical inventory. Keep that header with the restricted
run evidence.

Use the diagnostic build flags above, add the output directory and
`$gbl/libc/include` to the include path, and use `-fno-builtin` and
`-mno-stack-arg-probe`. Compile and link `nvme-durability-probe.c`,
`nvme-probe-memory.c`, `boot-state-efi.c` and `boot-state-record.c` into the
standalone diagnostic EFI. It never updates GPT or writes to a partition.

Confirm the blank prompt and acknowledge with uppercase W within 30 seconds.
The result screen shows the rejection stage if applicable and returns to
firmware on a keypress or after a further 30 seconds. Capture
`GENERATION_2_FLUSHED`. Power off the machine and boot the same diagnostic
again. Capture `GENERATION_2_READ_BACK_NO_WRITES`. Keep the cold-boot and
artifact evidence with the readback. This exercise checks durable committed
state through the tested firmware and disk. Continue to track legacy-writer
fencing and the product Secure Boot and TPM policy separately.

## Shared boot-state record

`boot-state-record.c` projects the existing shared persistence ABI over a
dedicated, preallocated 16 KiB region. Each of two records consists of a
4 KiB payload and a separate 4 KiB commit block. The payload keeps the full
expected snapshot, the operation identifier, and the replacement environment.
A writer updates the inactive payload, flushes, then writes and flushes its
commit block. Retries match the original request and repeat the durability
barrier. A torn record or an ambiguous generation cannot become current.

The file format provides torn-write detection. The platform remains responsible
for protecting and serializing accesses, confirming durable flush ordering,
binding to the selected disk and partition, qualifying writer fencing, and
provisioning the region through the installer. Consumers never initialize the
region on a corrupt read.

The staged EFI Block I/O adapter binds the transport to the exact selected
whole-disk handle and limits it to the supplied GPT extent. It accepts 512-byte
or 4 KiB logical sectors, applies the firmware's alignment rule, checks the
media ID on each operation and uses the firmware's `FlushBlocks` for every
barrier. Host checks cover the address bounds, alignment, flush requests,
identity changes, and the read/write path through the shared record.

The product backend must still supply the verified extent and qualify durable
ordering on the actual media. Its Android HAL and factory installer also need
to use that same region.

The Android-side transport in `boot-state-android.c` uses the same record
format through an already validated GPT partition descriptor. It checks the
block-device number, capacity and sector size, takes an exclusive advisory
writer lock, bounds each I/O to the reserved region and uses `fsync` for
barriers. The caller pins the partition identity, keeps the region unmounted
and fences legacy writers. The advisory lock coordinates consumers using
this same transport.

`check-boot-state-android.c` exercises the descriptor transport from Linux.
Run it only against a disposable, zero-initialized loop device with exactly
24 KiB. The fixture uses a 4 KiB start offset, writes two generations and
confirms readback after closing and reopening the descriptor.

### Factory partition

The protected-state installation profile puts the 16 KiB record region at
offset zero of a dedicated, 1 MiB-aligned `awai_boot_state` GPT partition.
The factory seeder accepts a 1024-byte environment created by `grub-editenv`
with slot A pending its first successful boot, slot B disabled, and
`abootctrl_global_snapshot_merge_status=none`. The firmware uses the merge
status to allow the first OTA slot switch. Keep both lines of the header so
the firmware and Android BootControl read the same bytes. The seeder creates
a new 1 MiB raw image and refuses to overwrite an existing image.

```sh
node android/desktop/pc-ab-device/osdk/build-ops.mts validate --action seed-boot-state \
  --param gblCheckout=/abs/gbl \
  --param out=/abs/task-output \
  --param factoryGrubenv=/abs/factory-grubenv
node android/desktop/pc-ab-device/osdk/build-ops.mts execute --run RUN_ID --receipt RECEIPT --approval REF
```

Record the seed's SHA-256 and supply the seed and digest to the
[factory disk assembler](../../pc-ab-device/install-media.md). The donor
must declare the dedicated partition. The assembler writes and reads back
the seed, and the installer copies and hashes the assembled partition.
A donor without this partition keeps the legacy layout. Product EFI and
Android must bind the installed partition identity before accessing the
record.
