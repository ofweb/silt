//! Local OpenRouter setup and composer data. Never proxy arbitrary
//! URLs, upstream error bodies or account identifiers to the page.
use super::{Failed, HttpResponse, IntoResponse, Json, Query, Request, State, StatusCode, Web, answer};
use crate::openrouter::{References, resolve};
use secrecy::{ExposeSecret, SecretString};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub(super) struct Lookup {
    workspace: String,
    model: Option<String>,
    #[serde(default)]
    account: bool,
}

fn failure(message: &str) -> Failed {
    Failed { status: StatusCode::BAD_GATEWAY, message: message.into() }
}

fn local(web: &Web) -> Result<(), Failed> {
    if web.lan.is_some() {
        return Err(failure("Configure OpenRouter on the daemon machine."));
    }
    Ok(())
}

pub(super) async fn settings(State(web): State<Web>) -> Result<HttpResponse, Failed> {
    local(&web)?;
    let data = crate::paths::data_dir();
    let refs = References::load(&data).map_err(failure)?;
    let path = silt_os::program_path();
    let found = |name| silt_os::find_program(name, &path).is_some();
    let view = json!({"refs":refs,"op":found("op"),"installed":silt_acp::registry::openma(&data).is_some(),
        "installer":found("node")&&found("npm"),"legacy":data.join("openrouter-billing-key").exists()});
    Ok(([(axum::http::header::CACHE_CONTROL, "no-store")], Json(view)).into_response())
}

pub(super) async fn save(State(web): State<Web>, Json(refs): Json<References>) -> Result<Json<bool>, Failed> {
    local(&web)?;
    refs.save(&crate::paths::data_dir()).map_err(failure)?;
    Ok(Json(true))
}

pub(super) async fn check(State(web): State<Web>, Json(refs): Json<References>) -> Result<Json<bool>, Failed> {
    local(&web)?;
    refs.validate().map_err(failure)?;
    for reference in [refs.inference, refs.billing].iter().filter(|r| !r.is_empty()) {
        resolve(reference).await.map_err(failure)?;
    }
    Ok(Json(true))
}

pub(super) async fn install(State(web): State<Web>) -> Result<Json<bool>, Failed> {
    use std::process::Stdio;
    local(&web)?;
    let data = crate::paths::data_dir();
    if crate::network::allowed(&data).offline {
        return Err(failure("Turn off offline mode to install Pi."));
    }
    let agents = data.join("agents");
    let dest = agents.join("openma-pi");
    if dest.exists() {
        return Err(failure("The Pi installation folder already exists. Check agents/openma-pi."));
    }
    let staging_error = |_| failure("Cannot prepare the Pi installation folder.");
    std::fs::create_dir_all(&agents).map_err(staging_error)?;
    let stage = tempfile::tempdir_in(&data).map_err(staging_error)?;
    let prefix = stage.path().join("agents/openma-pi");
    std::fs::create_dir_all(&prefix).map_err(staging_error)?;
    let path = silt_os::program_path();
    let npm = silt_os::find_program("npm", &path).ok_or_else(|| failure("Install Node.js and npm first."))?;
    let mut command = tokio::process::Command::new(npm);
    command
        .current_dir(stage.path())
        .env_clear()
        .env("PATH", path)
        .env("HOME", stage.path())
        .args(["install", "--prefix"])
        .arg(&prefix)
        .args([
            "--ignore-scripts",
            "--no-audit",
            "--no-fund",
            "--save-exact",
            "@openma/pi-acp@0.1.9",
            "@earendil-works/pi-coding-agent@1.5.2",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let status = tokio::time::timeout(std::time::Duration::from_secs(240), command.status()).await;
    if !matches!(status,Ok(Ok(s)) if s.success()) || silt_acp::registry::openma(stage.path()).is_none() {
        return Err(failure("Pi installation failed. Check Node.js, npm and access to the npm registry."));
    }
    std::fs::rename(prefix, dest).map_err(|_| failure("Cannot finish the Pi installation."))?;
    Ok(Json(true))
}

fn model_path(id: &str) -> Option<String> {
    let (owner, model) = id.split_once('/')?;
    let valid =
        |part: &str| !matches!(part, "" | "." | "..") && part.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._:".contains(&b));
    (valid(owner) && valid(model)).then(|| format!("models/{owner}/{model}/endpoints"))
}

async fn get(client: &reqwest::Client, path: &str, key: Option<&SecretString>) -> Result<Value, Failed> {
    let request = client.get(format!("https://openrouter.ai/api/v1/{path}"));
    let request = if let Some(key) = key { request.bearer_auth(key.expose_secret()) } else { request };
    let response = request.send().await.map_err(|_| failure("Cannot reach OpenRouter"))?;
    if !response.status().is_success() {
        return Err(failure(match response.status().as_u16() {
            401 | 403 => return Err(Failed { status: StatusCode::FORBIDDEN, message: "OpenRouter denied access".into() }),
            429 => "OpenRouter rate limit reached. Try again later.",
            _ => "OpenRouter request failed",
        }));
    }
    response
        .json::<Value>()
        .await
        .ok()
        .and_then(|mut v| v.get_mut("data").map(Value::take))
        .ok_or_else(|| failure("Unexpected OpenRouter response"))
}

fn summary(key: &Value, credits: &Value, management: bool) -> Value {
    let balance = credits["total_credits"].as_f64().zip(credits["total_usage"].as_f64()).map(|(total, used)| total - used);
    json!({"balance":balance, "management":management, "daily":key["usage_daily"].as_f64(),
        "weekly":key["usage_weekly"].as_f64(), "monthly":key["usage_monthly"].as_f64(),
        "remaining":key["limit_remaining"].as_f64()})
}

pub(super) async fn read(State(web): State<Web>, Query(query): Query<Lookup>) -> Result<HttpResponse, Failed> {
    let data = crate::paths::data_dir();
    let allowed = crate::network::allowed(&data);
    if web.lan.is_some() || allowed.offline || (query.account && !allowed.plan_usage) || (!query.account && !allowed.model_prices)
    {
        return Err(failure("OpenRouter access disabled. Check Settings › Network."));
    }
    let spaces = answer(&web, Request::Workspaces).await?;
    let space = spaces["workspaces"]
        .as_array()
        .and_then(|items| items.iter().find(|item| item["workspace"]["id"] == query.workspace))
        .filter(|item| {
            item["effective"].is_object() && item["effective"]["local_only"] != true && item["waiting_for_policy"] != true
        })
        .ok_or_else(|| failure("OpenRouter unavailable in this workspace"))?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|_| failure("Cannot start OpenRouter client"))?;
    let result = if query.account {
        let refs = References::load(&data).map_err(failure)?;
        let key = if refs.inference.is_empty() {
            space["workspace"]["env"]["OPENROUTER_API_KEY"]
                .as_str()
                .map(str::to_owned)
                .or_else(|| std::env::var("OPENROUTER_API_KEY").ok())
                .filter(|s| !s.is_empty())
                .map(SecretString::from)
        } else {
            Some(resolve(&refs.inference).await.map_err(failure)?)
        };
        let Some(key) = key.as_ref() else {
            return Ok(([(axum::http::header::CACHE_CONTROL, "no-store")], Json(Value::Null)).into_response());
        };
        let (usage, credits) = tokio::join!(get(&client, "key", Some(key)), get(&client, "credits", Some(key)));
        let usage = usage?;
        let fallback = if !refs.billing.is_empty() && matches!(&credits, Err(error) if error.status == StatusCode::FORBIDDEN) {
            resolve(&refs.billing).await.ok()
        } else {
            None
        };
        let credits = if let Some(secret) = &fallback { get(&client, "credits", Some(secret)).await } else { credits };
        let mut view = summary(&usage, &credits.unwrap_or_default(), fallback.is_some());
        view["billing_error"] = json!(!refs.billing.is_empty() && view["balance"].is_null());
        view
    } else if let Some(model) = query.model {
        let path = model_path(&model).ok_or_else(|| failure("Invalid model ID"))?;
        let data = get(&client, &path, None).await?;
        json!(
            data["endpoints"]
                .as_array()
                .ok_or_else(|| failure("Missing providers"))?
                .iter()
                .map(|e| json!({"name":e["tag"].as_str().or_else(|| e["provider_name"].as_str()),"pricing":e["pricing"]}))
                .collect::<Vec<_>>()
        )
    } else {
        let data = get(&client, "models", None).await?;
        json!(data.as_array().ok_or_else(|| failure("Missing models"))?.iter().filter_map(|m| {
            let id = m["id"].as_str()?;
            Some(json!({"id":id,"name":m["name"].as_str().unwrap_or(id),"context":m["context_length"],"pricing":m["pricing"],
                "tools":m["supported_parameters"].as_array().is_some_and(|p|p.iter().any(|v|v=="tools"))}))
        }).collect::<Vec<_>>())
    };
    Ok(([(axum::http::header::CACHE_CONTROL, "no-store")], Json(result)).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restrict_model_paths() {
        assert_eq!(model_path("deepseek/deepseek-v4-flash:free").unwrap(), "models/deepseek/deepseek-v4-flash:free/endpoints");
        for bad in ["../credits", "a/b/c", "a/b?key", "a/%2e", "/b"] {
            assert!(model_path(bad).is_none());
        }
    }

    #[test]
    fn balance_is_separate_from_key_budget() {
        let key = json!({"usage_daily":0,"limit_remaining":3,"label":"private"});
        let view = summary(&key, &json!({"total_credits":20,"total_usage":6.5}), true);
        assert_eq!(view["balance"], 13.5);
        assert_eq!(view["remaining"], 3.0);
        assert_eq!(view["daily"], 0.0);
        assert!(view.get("label").is_none());
        assert!(summary(&key, &Value::Null, false)["balance"].is_null());
    }
}
