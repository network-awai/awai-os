# MQR7 146 evaluation release (AWAI-4159)

Only the 7735HS factory evaluation uses these actions. This channel has no customer or pilot feed writes. A signature authenticates the distribution and does not assert that firmware trusts the live USB. Do not disable Secure Boot or use a customer's disk. No physical acceptance or production approval is claimed.

Keep the build-ops journal and the exact JSON stdout of the protected disk assembly, build-installer-usb and installer-vm-check as actions.jsonl, disk.json, iso.json and vm.json in a private evidence directory. The assembly run is the pinned gad build assemble-rc146-mqr7. The VM run must use the original ISO, compare=yes, overlay=no, ramMiB=24576 and capture the final screen. It verifies the blank virtual disk against all eleven copied partitions and protects the existing second disk. The boot observation in AWAI_FLEET_HISTORY must cover the same signed target-files. Never copy a physical or OTA success into a missing VM result.

Run from a checkout of merged main on the signing host, with a dedicated SSH agent holding the registered Secure Enclave handle. Verify the handle with the factory-key-status Function. Set AUDIT, EVIDENCE and ISO to absolute local paths. REV is the full verified main commit. Use the same audit directory for both operations.

    node sign-publish.mts function factory-key-status --audit "$AUDIT"
    node sign-publish.mts validate --action sign-factory-evaluation --issue AWAI-4159 --audit "$AUDIT" --folder "$EVIDENCE" --asset "$ISO" --build 1796450146 --target "$REV" --tag v17.0.1796450146-mqr7.eval.1
    node sign-publish.mts execute --audit "$AUDIT" --run "$SIGN_RUN" --receipt "$SIGN_RECEIPT"
    node sign-publish.mts validate --action publish-factory-evaluation --issue AWAI-4159 --audit "$AUDIT" --folder "$EVIDENCE" --asset "$ISO" --build 1796450146 --target "$REV" --tag v17.0.1796450146-mqr7.eval.1 --sign-run "$SIGN_RUN"
    node sign-publish.mts execute --audit "$AUDIT" --run "$PUBLISH_RUN" --receipt "$PUBLISH_RECEIPT"

Use the fresh run ID and receipt returned by each respective validation. Never retry an upload with overwrite. On failure, inspect the draft or released tag. To roll back, withdraw only that specific evaluation, preserve the receipts and leave earlier releases and feeds untouched.

## Independent verification

Trust the public key from this repository through an independent channel. The registered SHA256 fingerprint is BVSXuEvGhUylDy1cDMli3WnQUX06gbJX/2Kc1/rr5f0. Check the sole allowed_signers key against that pin before verifying.

    ssh-keygen -Y verify -f allowed_signers -I awai-release-21mbp -n awai-mqr7-factory-evaluation -s factory-evaluation.json.sig < factory-evaluation.json

Check the tag, model, byte counts and SHA-256 of every listed part. Concatenate exactly the manifest order into a new regular file. Check the final ISO byte count and SHA-256 before use. Stop if any step fails.
