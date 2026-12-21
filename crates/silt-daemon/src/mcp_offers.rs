//! A bounded machine-local history of tools/list responses. Never keep
//! credentials, arguments or schemas here. Only the daemon resolves run tokens.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize)]
pub(crate) struct Offer {
    run: String,
    time_ms: u64,
    server: String,
    names: Vec<String>,
    bytes: usize,
}

fn path(data: &Path, thread: &str) -> PathBuf {
    data.join("mcp-offers").join(blake3::hash(thread.as_bytes()).to_hex().as_str())
}

pub(crate) fn read(data: &Path, thread: &str) -> Vec<Offer> {
    std::fs::read(path(data, thread)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

pub(crate) fn record(data: &Path, thread: &str, token: &str, server: String, names: Vec<String>, bytes: usize) {
    if server.is_empty() || server.len() > 256 || names.len() > 4096 || names.iter().any(|name| name.len() > 512) {
        return;
    }
    // Multiple proxies may report their lists concurrently on blocking workers.
    static WRITER: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let Ok(_guard) = WRITER.lock() else { return };
    let run = blake3::hash(token.as_bytes()).to_hex()[..16].to_owned();
    let mut offers = read(data, thread);
    if let Some(last) = offers.iter().rev().find(|row| row.run == run && row.server == server)
        && last.names == names && last.bytes == bytes
    {
        return;
    }
    let time_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
    offers.push(Offer { run, time_ms, server, names, bytes });
    offers.drain(..offers.len().saturating_sub(128));
    let target = path(data, thread);
    let Some(dir) = target.parent() else { return };
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let Ok(mut file) = tempfile::NamedTempFile::new_in(dir) else { return };
    while let Ok(encoded) = serde_json::to_vec(&offers) {
        if encoded.len() <= 512 * 1024 {
            if std::io::Write::write_all(&mut file, &encoded).is_ok() {
                let _ = file.persist(&target);
            }
            return;
        }
        if offers.len() <= 1 {
            return;
        }
        offers.remove(0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_changes_and_separate_runs_without_storing_the_token() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        for (token, tool) in [("secret-one", "read"), ("secret-one", "read"), ("secret-one", "edit"), ("secret-two", "edit")] {
            record(data, "thread", token, "git".into(), vec![tool.into()], 100);
        }
        let rows = read(data, "thread");
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].run, rows[1].run);
        assert_ne!(rows[1].run, rows[2].run);
        assert!(!serde_json::to_string(&rows).unwrap().contains("secret-"));
        assert!(read(data, "other").is_empty());
    }
}
