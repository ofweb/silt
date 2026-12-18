//! Reading a streamed chat completion: server-sent events in, the reply's
//! pieces out.

use serde_json::Value;

/// Splits bytes as they arrive into the `data:` payloads of whole events.
#[derive(Debug, Default)]
pub struct Events {
    pending: Vec<u8>,
}

impl Events {
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<String> {
        self.pending.extend_from_slice(bytes);
        let mut payloads = Vec::new();
        while let Some(end) = self.pending.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.pending.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            let line = line.trim_end_matches(['\n', '\r']);
            if let Some(data) = line.strip_prefix("data:") {
                payloads.push(data.trim_start().to_owned());
            }
        }
        payloads
    }
}

/// What one streamed chunk adds.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Piece {
    pub text: Option<String>,
    /// What a reasoning model thinks before it answers.
    pub thought: Option<String>,
    /// OpenRouter's reasoning blocks, possibly signed or encrypted, as they
    /// stream: fragments [`merge`] puts together.
    pub details: Vec<Value>,
    pub usage: Option<Usage>,
    /// Pieces of the tool calls being written, by their place in the list.
    pub calls: Vec<CallPiece>,
    pub done: bool,
    pub failed: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CallPiece {
    pub index: usize,
    pub id: Option<String>,
    pub name: Option<String>,
    pub arguments: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Usage {
    pub prompt: u64,
    pub completion: u64,
    pub cached: u64,
    pub reasoning: u64,
}

pub fn piece(payload: &str) -> Piece {
    if payload == "[DONE]" {
        return Piece { done: true, ..Piece::default() };
    }
    let Ok(chunk) = serde_json::from_str::<Value>(payload) else {
        return Piece::default();
    };
    let delta = &chunk["choices"][0]["delta"];
    let nonempty = |value: &Value| value.as_str().filter(|text| !text.is_empty()).map(str::to_owned);
    Piece {
        text: nonempty(&delta["content"]),
        thought: nonempty(&delta["reasoning_content"]).or_else(|| nonempty(&delta["reasoning"])),
        details: delta["reasoning_details"].as_array().cloned().unwrap_or_default(),
        calls: delta["tool_calls"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|call| CallPiece {
                index: call["index"].as_u64().and_then(|index| usize::try_from(index).ok()).unwrap_or(0),
                id: nonempty(&call["id"]),
                name: nonempty(&call["function"]["name"]),
                arguments: call["function"]["arguments"].as_str().map(str::to_owned),
            })
            .collect(),
        usage: chunk["usage"].is_object().then(|| Usage {
            prompt: chunk["usage"]["prompt_tokens"].as_u64().unwrap_or(0),
            completion: chunk["usage"]["completion_tokens"].as_u64().unwrap_or(0),
            cached: chunk["usage"]["prompt_tokens_details"]["cached_tokens"].as_u64().unwrap_or(0),
            reasoning: chunk["usage"]["completion_tokens_details"]["reasoning_tokens"].as_u64().unwrap_or(0),
        }),
        done: false,
        failed: !chunk["error"].is_null() || chunk["choices"][0]["finish_reason"] == "error",
    }
}

/// Adds a streamed reasoning block to those so far: a fragment of the last
/// block, of its type and place, extends its text; any other starts one.
/// Blocks must go back to the model whole and in order.
pub fn merge(blocks: &mut Vec<Value>, fragment: Value) {
    const GROWS: [&str; 3] = ["text", "summary", "data"];
    let Some(last) = blocks.last_mut().and_then(Value::as_object_mut) else {
        blocks.push(fragment);
        return;
    };
    let Value::Object(fragment) = fragment else { return };
    let same = |key: &str| fragment.get(key).is_none_or(Value::is_null) || fragment.get(key) == last.get(key);
    if fragment.get("type") != last.get("type") || !same("index") || !same("id") {
        blocks.push(Value::Object(fragment));
        return;
    }
    for (key, value) in fragment {
        match (last.get_mut(&key), &value) {
            (Some(Value::String(so_far)), Value::String(more)) if GROWS.contains(&key.as_str()) => so_far.push_str(more),
            (_, Value::Null) => {}
            _ => {
                last.insert(key, value);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_are_split_however_the_bytes_arrive() {
        let stream = "data: {\"a\":1}\n\n: a comment\ndata: [DONE]\r\n\r\n";
        let mut events = Events::default();
        let mut payloads = Vec::new();
        for byte in stream.as_bytes() {
            payloads.extend(events.feed(std::slice::from_ref(byte)));
        }
        assert_eq!(payloads, ["{\"a\":1}", "[DONE]"]);
    }

    #[test]
    fn a_chunk_gives_its_text_thought_and_usage() {
        let text = piece(r#"{"choices":[{"delta":{"content":"Hel"}}]}"#);
        assert_eq!(text.text.as_deref(), Some("Hel"));
        let thought = piece(r#"{"choices":[{"delta":{"reasoning_content":"hmm"}}]}"#);
        assert_eq!(thought.thought.as_deref(), Some("hmm"));
        let usage = piece(r#"{"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":3}}"#);
        assert_eq!(usage.usage, Some(Usage { prompt: 10, completion: 3, cached: 0, reasoning: 0 }));
        assert!(piece("[DONE]").done);
        assert!(piece(r#"{"error":{"message":"unavailable"}}"#).failed);
        assert!(piece(r#"{"choices":[{"finish_reason":"error"}]}"#).failed);
        assert_eq!(piece("garbage"), Piece::default());
        assert_eq!(piece(r#"{"choices":[{"delta":{"content":""}}]}"#).text, None);
    }

    #[test]
    fn reasoning_blocks_are_put_together_from_their_fragments() {
        let chunks = [
            r#"{"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"Let me ","index":0,"format":"x"}]}}]}"#,
            r#"{"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"look.","index":0,"id":null}]}}]}"#,
            r#"{"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"","index":0,"signature":"sig"}]}}]}"#,
            r#"{"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.encrypted","data":"abc","index":1}]}}]}"#,
            r#"{"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"Again","index":2}]}}]}"#,
        ];
        let mut blocks = Vec::new();
        for chunk in chunks {
            for fragment in piece(chunk).details {
                merge(&mut blocks, fragment);
            }
        }
        assert_eq!(
            blocks,
            [
                serde_json::json!({"type":"reasoning.text","text":"Let me look.","index":0,"format":"x","signature":"sig"}),
                serde_json::json!({"type":"reasoning.encrypted","data":"abc","index":1}),
                serde_json::json!({"type":"reasoning.text","text":"Again","index":2}),
            ]
        );
    }

    #[test]
    fn a_tool_call_comes_in_pieces() {
        let first = piece(
            r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_file","arguments":"{\"pa"}}]}}]}"#,
        );
        let expected =
            CallPiece { index: 0, id: Some("c1".into()), name: Some("read_file".into()), arguments: Some(r#"{"pa"#.into()) };
        assert_eq!(first.calls, [expected]);
        let more = piece(r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\":1}"}}]}}]}"#);
        assert_eq!(more.calls[0].arguments.as_deref(), Some(r#"th":1}"#));
        assert_eq!(more.calls[0].id, None);
    }
}
