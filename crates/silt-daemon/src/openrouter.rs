//! Only references cross the settings boundary. Resolve them on demand.
use secrecy::{SecretString, zeroize::Zeroizing};
use serde::{Deserialize, Serialize};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, process::Command};

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct References {
    pub inference: String,
    pub billing: String,
}

const FILE: &str = "openrouter.json";
const INVALID: &str = "Use a 1Password reference like op://vault/item/field for each key.";
const UNAVAILABLE: &str = "Cannot read the OpenRouter key. Check the reference and unlock 1Password.";

fn valid(reference: &str) -> bool {
    let Some(path) = reference.strip_prefix("op://") else { return false };
    reference.len() <= 1024
        && !path.contains("sk-or-")
        && !path.contains(['?', '#', '\\'])
        && !path.chars().any(char::is_control)
        && matches!(path.split('/').count(), 3 | 4)
        && path.split('/').all(|p| !matches!(p, "" | "." | "..") && p.trim() == p)
}

pub(crate) fn changed_ms(data: &Path) -> i64 {
    std::fs::metadata(data.join(FILE))
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as i64)
}

impl References {
    pub fn validate(&self) -> Result<(), &'static str> {
        if [&self.inference, &self.billing].iter().any(|r| !r.is_empty() && !valid(r)) {
            return Err(INVALID);
        }
        if !self.billing.is_empty() && self.billing == self.inference {
            return Err("Use separate references for inference and billing.");
        }
        Ok(())
    }

    pub fn load(data: &Path) -> Result<Self, &'static str> {
        let bytes = match std::fs::read(data.join(FILE)) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(_) => return Err("Cannot read OpenRouter settings."),
        };
        let refs: Self = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        refs.validate()?;
        Ok(refs)
    }

    pub fn save(&self, data: &Path) -> Result<(), &'static str> {
        self.validate()?;
        let failed = |_| "Cannot save OpenRouter settings.";
        let stage = tempfile::NamedTempFile::new_in(data).map_err(failed)?;
        silt_os::write_private(stage.path(), &serde_json::to_vec(self).map_err(|_| INVALID)?).map_err(failed)?;
        stage.persist(data.join(FILE)).map_err(|e| failed(e.error))?;
        Ok(())
    }
}

pub(crate) async fn resolve(reference: &str) -> Result<SecretString, &'static str> {
    let op = silt_os::find_program("op", &silt_os::program_path()).ok_or("Install the 1Password CLI on the daemon machine.")?;
    read(&op, reference).await
}

async fn read(op: &Path, reference: &str) -> Result<SecretString, &'static str> {
    if !valid(reference) {
        return Err(INVALID);
    }
    tokio::time::timeout(Duration::from_secs(60), async {
        let mut child = Command::new(op)
            .args(["read", reference])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| UNAVAILABLE)?;
        let mut output = Zeroizing::new(Vec::with_capacity(1025));
        child.stdout.take().ok_or(UNAVAILABLE)?.take(1025).read_to_end(&mut output).await.map_err(|_| UNAVAILABLE)?;
        if output.len() > 1024 || !child.wait().await.is_ok_and(|s| s.success()) {
            return Err(UNAVAILABLE);
        }
        let key = std::str::from_utf8(&output).map_err(|_| UNAVAILABLE)?.trim_end();
        if !key
            .strip_prefix("sk-or-")
            .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b)))
        {
            return Err("The referenced field does not look like an OpenRouter key.");
        }
        Ok(SecretString::from(key))
    })
    .await
    .map_err(|_| "1Password timed out.")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use secrecy::ExposeSecret;

    #[test]
    fn only_references_persist() {
        let dir = tempfile::tempdir().unwrap();
        let mut refs = References { inference: "op://Personal/My account/API/key".into(), billing: String::new() };
        refs.save(dir.path()).unwrap();
        for bad in ["sk-or-test", "op://a/b/sk-or-test", "op://a//c", "op://a/b/..", "op://a/b/c?x", "op://a/b/c\n", "op://a/b"] {
            refs.billing = bad.into();
            assert!(refs.save(dir.path()).is_err());
        }
        assert!(References::load(dir.path()).unwrap().billing.is_empty());
        std::fs::write(dir.path().join(FILE), r#"{"inference":"sk-or-test","billing":""}"#).unwrap();
        assert!(References::load(dir.path()).is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn reads_one_field_without_echoing_output() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let op = dir.path().join("op");
        std::fs::write(
            &op,
            r#"#!/bin/sh
test "$1" = read && test "$#" = 2 || exit 1
echo sk-or-test
test "$2" = "op://Private/My item/key"
"#,
        )
        .unwrap();
        std::fs::set_permissions(&op, std::fs::Permissions::from_mode(0o700)).unwrap();
        let key = read(&op, "op://Private/My item/key").await.unwrap();
        assert_eq!(key.expose_secret(), "sk-or-test");
        assert!(!format!("{key:?}").contains("sk-or-test"));
        assert_eq!(read(&op, "op://Private/other/key").await.unwrap_err(), UNAVAILABLE);
    }
}
