// SPDX-License-Identifier: Apache-2.0
//! Boot parameters for the Generic x86_64 verified A/B startup path.

use core::fmt::{self, Display, Formatter, Write};

/// GPT partition identities captured from the selected whole disk.
#[derive(Clone, Copy)]
pub struct AwaiPartitions {
    /// Selected boot partition's UUID bytes as stored in GPT.
    pub boot: [u8; 16],
    /// Protected state partition's UUID bytes as stored in GPT.
    pub persist: [u8; 16],
    /// Dedicated boot-state GPT partition's UUID.
    pub boot_state: [u8; 16],
    /// The loader dropped a recovery request from `misc` before this start (AWAI-4308).
    pub recovery_refused: bool,
}

const HASH_ALG: &str = "androidboot.vbmeta.hash_alg";
const SIZE: &str = "androidboot.vbmeta.size";
const DIGEST: &str = "androidboot.vbmeta.digest";
const FSTAB_SUFFIX: &str = "androidboot.fstab_suffix";
/// Android reads this as `ro.boot.awai_recovery_request`.
const RECOVERY_REQUEST: &str = "androidboot.awai_recovery_request";

/// Fields owned by the verified loader or the pinned vendor boot settings.
pub fn protected_key(name: &str) -> bool {
    matches!(
        name,
        HASH_ALG
            | SIZE
            | DIGEST
            | FSTAB_SUFFIX
            | "androidboot.awai_ab_handoff"
            | "androidboot.awai_ab_persist_part_uuid"
            | "androidboot.awai_boot_state_part_uuid"
            | RECOVERY_REQUEST
            | "androidboot.boot_part_uuid"
            | "androidboot.force_normal_boot"
            | "androidboot.slot_suffix"
            | "androidboot.verifiedbootstate"
    )
}

struct Guid([u8; 16]);

impl Display for Guid {
    fn fmt(&self, f: &mut Formatter<'_>) -> fmt::Result {
        let [a, b, c, d, e, g, h, i, j, k, l, m, n, o, p, q] = self.0;
        write!(f, "{d:02x}{c:02x}{b:02x}{a:02x}-{g:02x}{e:02x}-{i:02x}{h:02x}-{j:02x}{k:02x}-{l:02x}{m:02x}{n:02x}{o:02x}{p:02x}{q:02x}")
    }
}

/// Append protected fields only after the caller's real libavb success.
/// libavb appends generated values after all vbmeta command-line descriptors.
pub fn append(
    out: &mut impl Write,
    parts: AwaiPartitions,
    slot: char,
    verified_cmdline: &str,
    vendor_bootconfig: &[u8],
) -> Result<(), fmt::Error> {
    let mut expected = [0x49, 0x41, 0x57, 0x41, 0, 0, 0x4f, 0x42, 0x80, 0, 0, 0, 0, 0, 0, 0];
    expected[15] = match slot {
        'a' => 0x0a,
        'b' => 0x0b,
        _ => return Err(fmt::Error),
    };
    if parts.boot != expected || parts.persist == [0; 16] || parts.persist == parts.boot
        || parts.boot_state == [0; 16] || parts.boot_state == parts.boot
        || parts.boot_state == parts.persist
    {
        return Err(fmt::Error);
    }
    let mut hash = None;
    let mut size = None;
    let mut digest = None;
    for item in verified_cmdline.split_ascii_whitespace() {
        if let Some((key, value)) = item.split_once('=') {
            match key {
                HASH_ALG => hash = Some(value),
                SIZE => size = Some(value),
                DIGEST => digest = Some(value),
                _ => (),
            }
        }
    }
    let Some(size) = size.and_then(|value| value.parse::<usize>().ok()) else {
        return Err(fmt::Error);
    };
    let Some(digest) = digest else { return Err(fmt::Error) };
    if hash != Some("sha256")
        || size == 0
        || digest.len() != 64
        || !digest.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(fmt::Error);
    }

    let config = core::str::from_utf8(vendor_bootconfig).map_err(|_| fmt::Error)?;
    let mut matching_fstab = false;
    for line in config.lines() {
        if let Some((key, value)) = line.split_once('=') {
            let key = key.trim();
            if key == FSTAB_SUFFIX
                && !matching_fstab
                && matches!(value.trim(), "generic_awai_ab" | "\"generic_awai_ab\"")
            {
                matching_fstab = true;
            } else if protected_key(key) {
                return Err(fmt::Error);
            }
        }
    }
    if !matching_fstab {
        return Err(fmt::Error);
    }

    writeln!(out, "androidboot.awai_ab_handoff=generic_x86_64_v3")?;
    writeln!(out, "androidboot.boot_part_uuid={}", Guid(parts.boot))?;
    writeln!(out, "androidboot.awai_ab_persist_part_uuid={}", Guid(parts.persist))?;
    writeln!(out, "androidboot.awai_boot_state_part_uuid={}", Guid(parts.boot_state))?;
    if parts.recovery_refused {
        writeln!(out, "{RECOVERY_REQUEST}=refused")?;
    }
    writeln!(out, "{HASH_ALG}=sha256\n{SIZE}={size}\n{DIGEST}={digest}")
}

#[cfg(test)]
mod tests {
    use super::*;
    extern crate std;
    use std::{format, string::String};

    const A: [u8; 16] = [0x49, 0x41, 0x57, 0x41, 0, 0, 0x4f, 0x42, 0x80, 0, 0, 0, 0, 0, 0, 0x0a];
    const PERSIST: [u8; 16] = [
        0xdb, 0xb8, 0x2e, 0x83, 0x6d, 0x84, 0x51, 0x4c, 0x9b, 0xcb, 0xb5, 0xba, 0x5c, 0x20, 0x1d,
        0x62,
    ];
    const BOOT_STATE: [u8; 16] = [0x17; 16];
    const FSTAB: &[u8] = b"androidboot.fstab_suffix = \"generic_awai_ab\"\n";
    const AVB_DIGEST: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn commandline() -> String {
        format!("{DIGEST}=untrusted {SIZE}=1 {HASH_ALG}=sha256 {SIZE}=4096 {DIGEST}={AVB_DIGEST}")
    }

    #[test]
    fn emits_three_guids_and_libavb_suffix() {
        let mut out = String::new();
        append(&mut out, AwaiPartitions { boot: A, persist: PERSIST, boot_state: BOOT_STATE, recovery_refused: false }, 'a', &commandline(), FSTAB)
            .unwrap();
        assert!(out.contains("androidboot.boot_part_uuid=41574149-0000-424f-8000-00000000000a\n"));
        assert!(out.contains(
            "androidboot.awai_ab_persist_part_uuid=832eb8db-846d-4c51-9bcb-b5ba5c201d62\n"
        ));
        assert!(out.contains("androidboot.awai_boot_state_part_uuid=17171717-1717-1717-1717-171717171717\n"));
        assert!(out.contains(&format!("{SIZE}=4096\n{DIGEST}={AVB_DIGEST}\n")));
        assert!(!out.contains("untrusted"));
        assert!(!out.contains("force_normal_boot"));
        assert!(!out.contains("awai_recovery_request"));
    }

    #[test]
    fn says_when_a_recovery_request_was_refused() {
        let mut out = String::new();
        let parts = AwaiPartitions { boot: A, persist: PERSIST, boot_state: BOOT_STATE, recovery_refused: true };
        append(&mut out, parts, 'a', &commandline(), FSTAB).unwrap();
        assert!(out.contains("androidboot.awai_recovery_request=refused\n"));
        // Neither the vbmeta command line nor the vendor image may say it instead of the loader.
        assert!(protected_key("androidboot.awai_recovery_request"));
        let spoof = b"androidboot.fstab_suffix=generic_awai_ab\nandroidboot.awai_recovery_request=none\n";
        assert!(append(&mut String::new(), parts, 'a', &commandline(), spoof).is_err());
    }

    #[test]
    fn rejects_wrong_slot_uuid_missing_digest_and_vendor_override() {
        let mut out = String::new();
        let parts = AwaiPartitions { boot: A, persist: PERSIST, boot_state: BOOT_STATE, recovery_refused: false };
        assert!(append(&mut out, parts, 'b', &commandline(), FSTAB).is_err());
        assert!(append(&mut out, parts, 'a', "", FSTAB).is_err());
        assert!(append(&mut out, parts, 'a', &commandline(), b"").is_err());
        let override_config =
            b"androidboot.fstab_suffix=generic_awai_ab\nandroidboot.force_normal_boot=1\n";
        assert!(append(&mut out, parts, 'a', &commandline(), override_config).is_err());
        assert!(append(&mut out, AwaiPartitions { boot_state: PERSIST, ..parts },
                       'a', &commandline(), FSTAB).is_err());
        let spoof = b"androidboot.fstab_suffix=generic_awai_ab\nandroidboot.awai_boot_state_part_uuid=1\n";
        assert!(append(&mut out, parts, 'a', &commandline(), spoof).is_err());
        assert!(out.is_empty());
    }
}
