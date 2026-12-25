use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{ipc::Channel, State};
use tokio::sync::{oneshot, Mutex};

const LOCAL: &str = "http://127.0.0.1:11435";
const OFFLINE: &str = "Start Clowd and enable Coding → API Server on 127.0.0.1:11435.";

#[derive(Default)]
pub struct ClowdSession(Mutex<Option<(String, oneshot::Sender<()>)>>);

#[derive(Deserialize, Serialize)]
pub struct Message {
    role: String,
    content: String,
}

fn client() -> Result<Client, String> {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())
}

async fn ready(client: &Client, base: &str) -> Result<(), String> {
    let response = client
        .get(format!("{base}/health"))
        .timeout(Duration::from_secs(4))
        .send()
        .await
        .map_err(|_| OFFLINE)?;
    if !response.status().is_success() {
        return Err(OFFLINE.into());
    }
    let health: Value = response.json().await.map_err(|_| OFFLINE)?;
    if health["kind"] != "clowd" || health["status"] != "ok" {
        return Err("Expected the Clowd API on port 11435.".into());
    }
    if health["model_loaded"] != true {
        return Err("Load a chat model in Clowd → Models, then reconnect.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn clowd_status() -> Result<(), String> {
    ready(&client()?, LOCAL).await
}

fn validate(messages: &[Message]) -> Result<(), String> {
    if messages.is_empty()
        || messages.len() > 13
        || messages.len() % 2 == 0
        || messages.iter().map(|m| m.content.len()).sum::<usize>() > 65536
        || messages.iter().enumerate().any(|(i, m)| {
            m.content.trim().is_empty() || m.role != if i % 2 == 0 { "user" } else { "assistant" }
        })
    {
        return Err("Start a new chat or use a smaller selection.".into());
    }
    Ok(())
}

async fn stream(
    client: Client, base: &str, messages: &[Message], key: Option<String>,
    mut emit: impl FnMut(String) -> Result<(), String>,
) -> Result<String, String> {
    validate(messages)?;
    ready(&client, base).await?;
    let mut request = client.post(format!("{base}/v1/chat/completions")).json(&json!({
        "model":"clowd", "messages":messages, "stream":true, "max_tokens":1536, "temperature":0.25
    }));
    if let Some(token) = key.filter(|value| !value.is_empty()) {
        request = request.bearer_auth(token);
    }
    let mut response = request.send().await.map_err(|_| OFFLINE)?;
    match response.status() {
        StatusCode::OK => {}
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
            return Err("Set CLOWD_API_KEY in DSCode's environment and restart DSCode.".into())
        }
        code => return Err(format!("Clowd returned {code}. Check the model and prompt length.")),
    }
    let mut pending = Vec::new();
    let mut answer = String::new();
    let mut total = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| "Clowd stream interrupted")? {
        total += chunk.len();
        if total > 4 * 1024 * 1024 {
            return Err("Clowd response exceeded the size limit.".into());
        }
        pending.extend_from_slice(&chunk);
        while let Some(end) = pending.iter().position(|byte| *byte == b'\n') {
            let line: Vec<_> = pending.drain(..=end).collect();
            let text = std::str::from_utf8(&line).map_err(|_| "Invalid Clowd response")?;
            let Some(data) = text.strip_prefix("data:").map(str::trim) else { continue };
            if data == "[DONE]" {
                return if answer.trim().is_empty() {
                    Err("Clowd returned an empty response.".into())
                } else {
                    Ok(answer)
                };
            }
            let event: Value = serde_json::from_str(data).map_err(|_| "Invalid Clowd event")?;
            if event.get("error").is_some() {
                return Err("Clowd stopped generation. Check the model's context limit.".into());
            }
            let choice = &event["choices"][0];
            if choice["finish_reason"] == "length" {
                return Err("Response incomplete. Try a smaller change.".into());
            }
            if let Some(token) = choice["delta"]["content"].as_str() {
                answer.push_str(token);
                emit(token.to_owned())?;
            }
        }
    }
    Err("Clowd disconnected before completing the response.".into())
}

#[tauri::command]
pub async fn clowd_chat(
    session: State<'_, ClowdSession>, id: String, messages: Vec<Message>, tokens: Channel<String>,
) -> Result<String, String> {
    let client = client()?;
    let (tx, rx) = oneshot::channel();
    {
        let mut active = session.0.lock().await;
        if active.is_some() {
            return Err("A Clowd request is already running.".into());
        }
        *active = Some((id.clone(), tx));
    }
    let result = tokio::select! {
        _ = rx => Err("Generation stopped.".into()),
        result = stream(client, LOCAL, &messages, std::env::var("CLOWD_API_KEY").ok(),
            |token| tokens.send(token).map_err(|e| e.to_string())) => result,
    };
    let mut active = session.0.lock().await;
    if active.as_ref().is_some_and(|(current, _)| *current == id) {
        active.take();
    }
    result
}

#[tauri::command]
pub async fn stop_clowd(session: State<'_, ClowdSession>, id: String) -> Result<(), String> {
    let mut active = session.0.lock().await;
    if active.as_ref().is_some_and(|(current, _)| *current == id) {
        if let Some((_, tx)) = active.take() {
            let _ = tx.send(());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    async fn fixture(health: &'static str, response: Option<&'static str>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            for (index, body) in std::iter::once(health).chain(response).enumerate() {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = vec![0; 4096];
                let mut n = 0;
                while !buf[..n].windows(4).any(|w| w == b"\r\n\r\n") {
                    let count = socket.read(&mut buf[n..]).await.unwrap();
                    assert!(count > 0);
                    n += count;
                }
                let request = String::from_utf8_lossy(&buf[..n]);
                if index == 0 {
                    assert!(request.starts_with("GET /health "));
                    assert!(!request.contains("Bearer"));
                } else {
                    assert!(request.starts_with("POST /v1/chat/completions "));
                    assert!(request.contains("Bearer test-fixture"));
                }
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                socket.write_all(header.as_bytes()).await.unwrap();
                for part in body.as_bytes().chunks(3) {
                    socket.write_all(part).await.unwrap();
                }
            }
        });
        base
    }

    #[tokio::test]
    async fn clowd_streams_unicode_and_rejects_partial_answers() {
        let health = r#"{"status":"ok","kind":"clowd","model_loaded":true}"#;
        let messages = [Message { role: "user".into(), content: "Explain this".into() }];
        let base = fixture(
            health,
            Some(concat!(
                "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\r\n\r\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"hé\"}}]}\n\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"llo\"}}]}\n\n",
                "data: [DONE]\n\n"
            )),
        )
        .await;
        let mut tokens = Vec::new();
        let answer =
            stream(client().unwrap(), &base, &messages, Some("test-fixture".into()), |token| {
                tokens.push(token);
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(answer, "héllo");
        assert_eq!(tokens, ["hé", "llo"]);
        let base =
            fixture(health, Some("data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n"))
                .await;
        assert!(stream(client().unwrap(), &base, &messages, Some("test-fixture".into()), |_| Ok(
            ()
        ))
        .await
        .is_err());
    }

    #[tokio::test]
    async fn clowd_requires_ready_local_service_and_bounded_messages() {
        for body in [
            r#"{"kind":"other","status":"ok","model_loaded":true}"#,
            r#"{"kind":"clowd","status":"ok","model_loaded":false}"#,
        ] {
            let base = fixture(body, None).await;
            assert!(ready(&client().unwrap(), &base).await.is_err());
        }
        assert!(validate(&[Message { role: "system".into(), content: "invalid".into() }]).is_err());
        assert!(validate(&[Message { role: "user".into(), content: "a".repeat(65537) }]).is_err());
    }
}
