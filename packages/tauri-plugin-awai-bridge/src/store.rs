//! Atomic native journal store for the Awai device bridge (AWAI-4599).
//!
//! State lives in the calling app's own private data directory as
//! `awai-bridge-state.json`. Writes are atomic (write `.tmp`, fsync, rename,
//! fsync parent dir) and guarded by a monotonic `revision` CAS. A payload is
//! bounded to 128 KiB of UTF-8 JSON. Malformed JSON or a foreign schema is
//! preserved byte-for-byte and every write is refused fail-closed, matching
//! the `awai-shell` host.js contract and app-yotei#30.
//!
//! This module performs no network I/O, holds no secrets (ADR-0093) and
//! accepts no caller-supplied paths. The directory is fixed by the host app.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Envelope schema shared with `packages/awai-shell/host.js`.
pub const SCHEMA: &str = "awai.shell.host.v1";
/// Bridge advertisement schema returned by `bridge_status`.
pub const BRIDGE_SCHEMA: &str = "awai.bridge.v1";
/// File name inside the app-private data directory.
pub const STATE_FILE: &str = "awai-bridge-state.json";
/// Maximum UTF-8 byte length of the stored envelope (128 KiB).
pub const MAX_BYTES: usize = 131_072;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BridgeState {
    pub schema: String,
    pub revision: u64,
    pub data: Value,
}

impl BridgeState {
    pub fn empty() -> Self {
        Self {
            schema: SCHEMA.to_string(),
            revision: 0,
            data: Value::Null,
        }
    }
}

/// Errors surface as stable machine-readable codes to the WebView and to
/// the signature-protected ContentProvider.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoreError(pub &'static str);

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.0)
    }
}
impl std::error::Error for StoreError {}

fn err(code: &'static str) -> StoreError {
    StoreError(code)
}

fn serialize_bounded(state: &BridgeState) -> Result<String, StoreError> {
    let raw = serde_json::to_string(state).map_err(|_| err("invalid-data"))?;
    if raw.len() > MAX_BYTES {
        return Err(err("data-too-large"));
    }
    Ok(raw)
}

/// Validate raw bytes as a bridge envelope. Malformed JSON, a foreign
/// schema, a non-integer or zero revision on a written envelope, or a
/// missing `data` field all fail closed as `unreadable-state`. The caller
/// must preserve the original bytes untouched in that case.
pub fn parse_envelope(raw: &str) -> Result<BridgeState, StoreError> {
    if raw.len() > MAX_BYTES {
        return Err(err("data-too-large"));
    }
    let value: Value = serde_json::from_str(raw).map_err(|_| err("unreadable-state"))?;
    parse_value(&value)
}

fn parse_value(value: &Value) -> Result<BridgeState, StoreError> {
    let obj = value.as_object().ok_or_else(|| err("unreadable-state"))?;
    let schema = obj
        .get("schema")
        .and_then(Value::as_str)
        .ok_or_else(|| err("unreadable-state"))?;
    if schema != SCHEMA {
        return Err(err("unreadable-state"));
    }
    let revision = obj
        .get("revision")
        .and_then(Value::as_u64)
        .ok_or_else(|| err("unreadable-state"))?;
    if revision == 0 {
        return Err(err("unreadable-state"));
    }
    let data = obj.get("data").ok_or_else(|| err("unreadable-state"))?.clone();
    let state = BridgeState {
        schema: SCHEMA.to_string(),
        revision,
        data,
    };
    serialize_bounded(&state)?;
    Ok(state)
}

/// Native journal store scoped to one app-private directory.
pub struct BridgeStore {
    dir: PathBuf,
    lock: Mutex<()>,
}

impl BridgeStore {
    pub fn new(dir: impl AsRef<Path>) -> Self {
        Self {
            dir: dir.as_ref().to_path_buf(),
            lock: Mutex::new(()),
        }
    }

    pub fn state_path(&self) -> PathBuf {
        self.dir.join(STATE_FILE)
    }

    fn tmp_path(&self) -> PathBuf {
        self.dir.join(format!("{STATE_FILE}.tmp"))
    }

    /// Read the current envelope. A missing file is revision 0 with null
    /// data. Existing but unreadable bytes fail closed and are preserved.
    pub fn read(&self) -> Result<BridgeState, StoreError> {
        let _guard = self.lock.lock().map_err(|_| err("storage-unavailable"))?;
        self.read_unlocked()
    }

    fn read_unlocked(&self) -> Result<BridgeState, StoreError> {
        match fs::read_to_string(self.state_path()) {
            Ok(raw) => parse_envelope(&raw),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BridgeState::empty()),
            Err(_) => Err(err("storage-unavailable")),
        }
    }

    /// CAS write. `expected_revision` must equal the current revision or
    /// the write is rejected with `state-conflict` and nothing changes.
    /// Malformed on-disk state refuses every write fail-closed.
    pub fn write(
        &self,
        expected_revision: u64,
        data: Value,
    ) -> Result<BridgeState, StoreError> {
        let _guard = self.lock.lock().map_err(|_| err("storage-unavailable"))?;
        let current = self.read_unlocked()?;
        if current.revision != expected_revision {
            return Err(err("state-conflict"));
        }
        if expected_revision == u64::MAX {
            return Err(err("revision-exhausted"));
        }
        let next = BridgeState {
            schema: SCHEMA.to_string(),
            revision: expected_revision + 1,
            data,
        };
        let raw = serialize_bounded(&next)?;
        self.write_atomically(&raw)?;
        Ok(next)
    }

    fn write_atomically(&self, raw: &str) -> Result<(), StoreError> {
        fs::create_dir_all(&self.dir).map_err(|_| err("storage-unavailable"))?;
        let tmp = self.tmp_path();
        {
            let mut file = fs::File::create(&tmp).map_err(|_| err("storage-unavailable"))?;
            file.write_all(raw.as_bytes())
                .and_then(|_| file.sync_all())
                .map_err(|_| err("storage-unavailable"))?;
        }
        fs::rename(&tmp, self.state_path()).map_err(|_| err("storage-unavailable"))?;
        #[cfg(unix)]
        if let Ok(dir_file) = fs::File::open(&self.dir) {
            let _ = dir_file.sync_all();
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::Arc;

    fn temp_dir(tag: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!(
            "awai-bridge-test-{tag}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).expect("create temp dir");
        base
    }

    fn cleanup(dir: &Path) {
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn empty_store_reads_revision_zero() {
        let dir = temp_dir("empty");
        let store = BridgeStore::new(&dir);
        let state = store.read().expect("empty read");
        assert_eq!(state.revision, 0);
        assert_eq!(state.data, Value::Null);
        assert_eq!(state.schema, SCHEMA);
        cleanup(&dir);
    }

    #[test]
    fn write_cas_success_increments_revision() {
        let dir = temp_dir("cas-ok");
        let store = BridgeStore::new(&dir);
        let written = store.write(0, json!([1, 2, 3])).expect("first write");
        assert_eq!(written.revision, 1);
        assert_eq!(written.data, json!([1, 2, 3]));
        let reread = BridgeStore::new(&dir).read().expect("reread");
        assert_eq!(reread, written);
        let second = store.write(1, json!("next")).expect("second write");
        assert_eq!(second.revision, 2);
        cleanup(&dir);
    }

    #[test]
    fn stale_expected_revision_is_state_conflict() {
        let dir = temp_dir("cas-stale");
        let store = BridgeStore::new(&dir);
        store.write(0, json!("v1")).expect("write v1");
        let err = store.write(0, json!("v2")).expect_err("stale write must fail");
        assert_eq!(err.0, "state-conflict");
        assert_eq!(store.read().expect("read").data, json!("v1"));
        cleanup(&dir);
    }

    #[test]
    fn oversized_payload_rejected_and_disk_unchanged() {
        let dir = temp_dir("oversized");
        let store = BridgeStore::new(&dir);
        let big = "x".repeat(MAX_BYTES);
        let err = store.write(0, json!(big)).expect_err("oversized must fail");
        assert_eq!(err.0, "data-too-large");
        assert_eq!(store.read().expect("read").revision, 0);
        assert!(!store.state_path().exists());
        cleanup(&dir);
    }

    #[test]
    fn malformed_json_preserved_and_writes_refused() {
        let dir = temp_dir("malformed");
        let store = BridgeStore::new(&dir);
        fs::write(store.state_path(), b"broken{").expect("seed malformed");
        let read_err = store.read().expect_err("malformed read must fail");
        assert_eq!(read_err.0, "unreadable-state");
        let write_err = store.write(0, json!([])).expect_err("malformed write must fail");
        assert_eq!(write_err.0, "unreadable-state");
        assert_eq!(fs::read(store.state_path()).expect("bytes"), b"broken{");
        cleanup(&dir);
    }

    #[test]
    fn foreign_schema_preserved_and_writes_refused() {
        let dir = temp_dir("foreign");
        let store = BridgeStore::new(&dir);
        let foreign = r#"{"schema":"other.app.v9","revision":7,"data":{}}"#;
        fs::write(store.state_path(), foreign).expect("seed foreign");
        assert_eq!(store.read().expect_err("foreign read").0, "unreadable-state");
        assert_eq!(
            store.write(7, json!([])).expect_err("foreign write").0,
            "unreadable-state"
        );
        assert_eq!(fs::read_to_string(store.state_path()).expect("bytes"), foreign);
        cleanup(&dir);
    }

    #[test]
    fn concurrent_cas_has_exactly_one_winner() {
        let dir = temp_dir("concurrent");
        let store = Arc::new(BridgeStore::new(&dir));
        let mut handles = Vec::new();
        for i in 0..8u64 {
            let shared = Arc::clone(&store);
            handles.push(std::thread::spawn(move || {
                shared.write(0, json!({"writer": i}))
            }));
        }
        let results: Vec<_> = handles
            .into_iter()
            .map(|h| h.join().expect("join writer"))
            .collect();
        let winners = results.iter().filter(|r| r.is_ok()).count();
        assert_eq!(winners, 1);
        for result in &results {
            if let Err(e) = result {
                assert_eq!(e.0, "state-conflict");
            }
        }
        assert_eq!(store.read().expect("final read").revision, 1);
        cleanup(&dir);
    }
}
