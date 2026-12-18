//! One private gateway per Silt (OpenRouter) run. The local model gateway
//! never handles online inference. Only the selected model can be billed.
use crate::core::CoreError;
use std::path::{Path, PathBuf};

pub(crate) fn profile(data: &Path, thread: silt_types::ThreadId) -> PathBuf {
    data.join("router-sessions").join(thread.to_string())
}

pub(crate) fn selected(settings: &[(String, String)]) -> Result<&str, CoreError> {
    let mut models = settings.iter().filter(|(k, _)| k == "model");
    let Some((_, model)) = models.next() else { return Err(invalid()) };
    let Some(id) = model.strip_prefix("openrouter/") else { return Err(invalid()) };
    if models.next().is_some()
        || id.len() > 256
        || !id.contains('/')
        || !id
            .split('/')
            .all(|s| !matches!(s, "" | "." | "..") && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._:".contains(&b)))
    {
        return Err(invalid());
    }
    Ok(model)
}

fn invalid() -> CoreError {
    CoreError::Invalid("Choose an OpenRouter model with tool support before starting Silt.".into())
}

pub(crate) fn check(data: &Path, reach: Option<&silt_workspace::Reach>) -> Result<(), CoreError> {
    use silt_workspace::Network;
    if !cfg!(unix)
        || !reach.is_some_and(|r| {
            matches!(r.network, Network::Gateway | Network::Full)
                && (r.hosts.is_empty() || r.hosts.iter().any(|h| silt_gateway::matches(h, "openrouter.ai")))
        })
    {
        return Err(CoreError::Invalid(
            "Silt (OpenRouter) needs Silt’s sandbox on Linux or macOS with Gateway or Full network access to openrouter.ai."
                .into(),
        ));
    }
    if crate::network::allowed(data).offline {
        return Err(CoreError::Invalid("OpenRouter is unavailable offline.".into()));
    }
    Ok(())
}

#[cfg(unix)]
pub(crate) use relay::start;

#[cfg(unix)]
mod relay {
    use super::*;
    use axum::{
        Json, Router,
        body::Body,
        extract::{DefaultBodyLimit, State},
        http::{HeaderMap, StatusCode, header},
        response::{IntoResponse, Response},
        routing::{get, post},
    };
    use secrecy::{ExposeSecret, SecretString};
    use serde_json::{Value, json};
    use std::{sync::Arc, time::Duration};
    use tokio::sync::watch;

    const BASE: &str = "https://openrouter.ai/api/v1";

    struct Run {
        data: PathBuf,
        token: String,
        key: SecretString,
        client: reqwest::Client,
        model: Value,
        end: watch::Receiver<bool>,
    }

    impl Run {
        fn authorized(&self, headers: &HeaderMap) -> bool {
            self.end.has_changed().is_ok()
                && headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|s| s.strip_prefix("Bearer "))
                    == Some(&self.token)
        }
    }

    async fn models(State(run): State<Arc<Run>>, headers: HeaderMap) -> Response {
        if !run.authorized(&headers) {
            return StatusCode::UNAUTHORIZED.into_response();
        }
        Json(json!({"data":[run.model]})).into_response()
    }

    fn error(status: StatusCode, message: &str) -> Response {
        (status, Json(json!({"error":{"message":message}}))).into_response()
    }

    fn request(model: &Value, body: &mut Value) -> Option<Value> {
        if body["model"] != model["id"] || !body["messages"].is_array() {
            return None;
        }
        let mut out = json!({
            "model": model["id"].as_str()?.strip_prefix("openrouter/")?,
            "messages": body["messages"].take(),
            "stream": body["stream"]==true
        });
        if body["tools"].is_array() {
            out["tools"] = body["tools"].take();
        }
        if out["stream"] == true {
            out["stream_options"] = json!({"include_usage":true});
        }
        let effort = &body["reasoning"]["effort"];
        if effort.is_string() && model["efforts"].as_array().is_some_and(|efforts| efforts.contains(effort)) {
            out["reasoning"] = json!({"effort": effort});
        }
        for message in out["messages"].as_array_mut()? {
            let message = message.as_object_mut()?;
            // Blocks, where the model gave them, carry the same reasoning signed.
            if let Some(thought) = message.remove("reasoning_content")
                && !message.get("reasoning_details").is_some_and(|details| details.as_array().is_some_and(|d| !d.is_empty()))
            {
                message.insert("reasoning".into(), thought);
            }
        }
        Some(out)
    }

    async fn forward(State(run): State<Arc<Run>>, headers: HeaderMap, Json(mut body): Json<Value>) -> Response {
        if !run.authorized(&headers) {
            return StatusCode::UNAUTHORIZED.into_response();
        }
        if crate::network::allowed(&run.data).offline {
            return error(StatusCode::FORBIDDEN, "OpenRouter is offline.");
        }
        let Some(body) = request(&run.model, &mut body) else {
            return error(StatusCode::BAD_REQUEST, "The selected OpenRouter model changed.");
        };
        let mut end = run.end.clone();
        let send = run.client.post(format!("{BASE}/chat/completions")).bearer_auth(run.key.expose_secret()).json(&body).send();
        let response = tokio::select! {
            _=end.changed()=>return StatusCode::GONE.into_response(),
            answer=send=>answer,
        };
        let Ok(response) = response else { return error(StatusCode::BAD_GATEWAY, "Cannot reach OpenRouter.") };
        let status = response.status();
        if !status.is_success() {
            return error(
                status,
                match status.as_u16() {
                    401 | 403 => "OpenRouter denied access. Check the inference key and model permissions.",
                    402 => "OpenRouter needs more credits.",
                    429 => "OpenRouter rate limit reached.",
                    _ => "OpenRouter could not serve this request. Check the model and its available providers.",
                },
            );
        }
        let content = if body["stream"] == true { "text/event-stream" } else { "application/json" };
        ([(header::CONTENT_TYPE, content)], Body::from_stream(response.bytes_stream())).into_response()
    }

    /// Dropping this guard ends the listener and invalidates existing connections.
    pub(crate) struct Guard {
        _end: watch::Sender<bool>,
    }

    fn describe(catalog: &Value, id: &str) -> Option<Value> {
        let item = catalog["data"].as_array()?.iter().find(|m| {
            m["id"] == id && m["supported_parameters"].as_array().is_some_and(|params| params.iter().any(|p| p == "tools"))
        })?;
        let efforts: Vec<&str> =
            item["reasoning"]["supported_efforts"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        let default = item["reasoning"]["default_effort"].as_str().filter(|effort| efforts.contains(effort));
        Some(json!({
            "id":format!("openrouter/{id}"),
            "name":item["name"],
            "context":item["context_length"].as_u64().filter(|n|*n>0).unwrap_or(8192),
            "vision":false,
            "efforts":efforts,
            "default_effort":default
        }))
    }

    pub(crate) async fn start(
        data: &Path,
        sandbox: &crate::acp::AcpSandbox,
        given: &mut Vec<(String, String)>,
    ) -> Result<Guard, CoreError> {
        check(data, Some(&sandbox.reach))?;
        let model = given.iter().find(|(name, _)| name == "SILT_LOCAL_MODEL").map(|(_, v)| v.clone()).ok_or_else(invalid)?;
        let id = model.strip_prefix("openrouter/").ok_or_else(invalid)?;
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(120))
            .build()
            .map_err(|_| CoreError::Invalid("Cannot start the OpenRouter client.".into()))?;
        let failed = || CoreError::Invalid("Cannot verify the OpenRouter model catalogue.".into());
        let catalog: Value = client
            .get(format!("{BASE}/models"))
            .timeout(Duration::from_secs(20))
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|_| failed())?
            .json()
            .await
            .map_err(|_| failed())?;
        let model = describe(&catalog, id).ok_or_else(invalid)?;
        let refs = crate::openrouter::References::load(data).map_err(|e| CoreError::Invalid(e.into()))?;
        let key = if refs.inference.is_empty() {
            given
                .iter()
                .rev()
                .find(|(k, _)| k == "OPENROUTER_API_KEY")
                .map(|(_, v)| v.clone())
                .or_else(|| std::env::var("OPENROUTER_API_KEY").ok())
                .filter(|v| !v.is_empty())
                .map(SecretString::from)
                .ok_or_else(|| {
                    CoreError::Invalid("Add an inference reference in Settings › OpenRouter or set OPENROUTER_API_KEY.".into())
                })?
        } else {
            crate::openrouter::resolve(&refs.inference).await.map_err(|e| CoreError::Invalid(e.into()))?
        };
        std::fs::create_dir_all(&sandbox.scratch)?;
        let dir = tempfile::tempdir_in(&sandbox.scratch)?;
        let socket = crate::sandbox::short_socket(dir.path(), "model.sock")?;
        let listener = tokio::net::UnixListener::bind(&socket)?;
        std::fs::set_permissions(&socket, std::os::unix::fs::PermissionsExt::from_mode(0o600))?;
        let token = uuid::Uuid::new_v4().simple().to_string();
        given.retain(|(name, _)| {
            !matches!(name.as_str(), "OPENROUTER_API_KEY" | "SILT_MODEL_URL" | "SILT_MODEL_TOKEN" | "SILT_ROUTER_SOCKET")
        });
        given.extend([
            ("SILT_MODEL_URL".into(), "http://localhost".into()),
            ("SILT_MODEL_TOKEN".into(), token.clone()),
            ("SILT_ROUTER_SOCKET".into(), socket.to_string_lossy().into_owned()),
        ]);
        let (tx, mut end) = watch::channel(false);
        let run = Arc::new(Run { data: data.into(), token, key, client, model, end: end.clone() });
        let app = Router::new()
            .route("/v1/models", get(models))
            .route("/v1/chat/completions", post(forward))
            .layer(DefaultBodyLimit::max(64 << 20))
            .with_state(run);
        tokio::spawn(async move {
            let _dir = dir;
            let _ = axum::serve(listener, app)
                .with_graceful_shutdown(async move {
                    let _ = end.changed().await;
                })
                .await;
            let _ = std::fs::remove_file(socket);
        });
        Ok(Guard { _end: tx })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn model_must_be_explicit_available_and_support_tools() {
            let catalog = json!({"data":[{"id":"a/b","supported_parameters":["tools"],"context_length":16384},{"id":"a/c"}]});
            assert_eq!(describe(&catalog, "a/b").unwrap()["context"], 16384);
            assert!(describe(&catalog, "a/c").is_none());
            assert!(describe(&catalog, "a/d").is_none());
            assert!(selected(&[]).is_err());
            for id in ["local:a", "openrouter/../a", "openrouter/a/b?x", "openrouter/"] {
                assert!(selected(&[("model".into(), id.into())]).is_err());
            }
            assert!(selected(&[("model".into(), "openrouter/a/b:free".into())]).is_ok());
        }

        #[test]
        fn enforces_the_sandbox_hosts_and_offline_switch() {
            let dir = tempfile::tempdir().unwrap();
            let mut reach = silt_workspace::Reach {
                network: silt_workspace::Network::Gateway,
                hosts: vec!["example.com".into()],
                ..Default::default()
            };
            assert!(check(dir.path(), None).is_err());
            assert!(check(dir.path(), Some(&reach)).is_err());
            reach.hosts = vec!["openrouter.ai".into()];
            assert!(check(dir.path(), Some(&reach)).is_ok());
            std::fs::write(dir.path().join("network.json"), r#"{"offline":true}"#).unwrap();
            assert!(check(dir.path(), Some(&reach)).is_err());
        }

        #[tokio::test]
        async fn token_is_specific_to_one_live_run() {
            let (tx, end) = watch::channel(false);
            let run = Arc::new(Run {
                data: PathBuf::new(),
                token: "test".into(),
                key: SecretString::from("private"),
                client: reqwest::Client::new(),
                model: json!({"id":"openrouter/a/b"}),
                end,
            });
            let mut headers = HeaderMap::new();
            headers.insert(header::AUTHORIZATION, "Bearer other".parse().unwrap());
            assert_eq!(models(State(run.clone()), headers.clone()).await.status(), StatusCode::UNAUTHORIZED);
            headers.insert(header::AUTHORIZATION, "Bearer test".parse().unwrap());
            assert_eq!(models(State(run.clone()), headers.clone()).await.status(), StatusCode::OK);
            drop(tx);
            assert_eq!(models(State(run), headers).await.status(), StatusCode::UNAUTHORIZED);
        }

        #[test]
        fn only_forwards_the_selected_model_and_known_fields() {
            let model = json!({"id":"openrouter/a/b"});
            let mut body = json!({"model":"openrouter/a/c","messages":[],"provider":"x"});
            assert!(request(&model, &mut body).is_none());
            body["model"] = model["id"].clone();
            let sent = request(&model, &mut body).unwrap();
            assert_eq!(sent, json!({"model":"a/b","messages":[],"stream":false}));
        }

        #[test]
        fn passes_reasoning_on_and_only_an_effort_the_model_takes() {
            let catalog = json!({"data":[{"id":"a/b","supported_parameters":["tools","reasoning"],
                "reasoning":{"supported_efforts":["high","low","none"],"default_effort":"high"}}]});
            let model = describe(&catalog, "a/b").unwrap();
            assert_eq!(model["efforts"], json!(["high", "low", "none"]));
            assert_eq!(model["default_effort"], "high");
            let blocks = json!([{"type":"reasoning.encrypted","data":"x"}]);
            let mut body = json!({"model":"openrouter/a/b","reasoning":{"effort":"low","max_tokens":9},"messages":[
                {"role":"assistant","content":"","reasoning_content":"plain"},
                {"role":"assistant","content":"","reasoning_content":"sum","reasoning_details":blocks}]});
            let sent = request(&model, &mut body.clone()).unwrap();
            assert_eq!(sent["reasoning"], json!({"effort":"low"}));
            assert_eq!(sent["messages"][0], json!({"role":"assistant","content":"","reasoning":"plain"}));
            assert_eq!(sent["messages"][1], json!({"role":"assistant","content":"","reasoning_details":blocks}));
            body["reasoning"]["effort"] = json!("max");
            assert!(request(&model, &mut body).unwrap().get("reasoning").is_none());
            let plain = describe(&json!({"data":[{"id":"a/c","supported_parameters":["tools"]}]}), "a/c").unwrap();
            assert_eq!(plain["efforts"], json!([]));
            assert!(plain["default_effort"].is_null());
        }
    }
}
