# Generic x86_64 EFI verified A/B handoff

Stage the adapter in a clean, private copy of retained GBL overlay
`f0b55183f5bff06ebe0d7b6877ef35c4d35c91a5`. That revision contains E2's
Boot Services registrar, whole-disk GPT reader and EFI protocol tables
on top of GBL's `5faf20c56ea31105be0e40dbc0c860d0e20e5ed2`.

```sh
bash stage-pinned-gbl.sh "$GBL_CHECKOUT"
bash check-host.sh "$GBL_CHECKOUT" "$RUSTC" "$TASK_OUTPUT"
```

Staging refuses local changes, including files outside the adapter patch. Use
a fresh checkout for retries so a complete link starts from the same source.

The reference target links `linked-backend-none.c`. It denies registration
before it can publish either EFI protocol. An approved product backend must
be linked in its place and bind its tables and policy to the same whole-media
EFI handle and persist GPT identity. The state backend must prove durable
atomic updates and fencing of direct legacy writers. The protected NV policy
must also prove current provisioning and access for each AVB rollback index.

After libavb succeeds on a locked, green, non-recovery boot, the x64 Android
loader emits the selected root boot and persist UUIDs and the generated
libavb digest fields. The verified vendor ramdisk carries the Generic A/B
fstab suffix. The route uses the normal boot ABI in
[the Android integration](../ab/README.md). Ramboot and post-verification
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
