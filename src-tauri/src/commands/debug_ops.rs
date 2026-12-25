use dscode_dap::DapError;
use dscode_dap::DebugAdapterPool;
use dscode_dap::{
    Breakpoint, DebugManager, DebugSession, DebugState, LaunchRequestArguments, SourceBreakpoint,
};
use std::sync::Mutex;
use tauri::{Emitter, State};
use serde_json::{json, Value};
use tokio::sync::RwLock;

#[tauri::command]
pub async fn create_debug_session(
    app: tauri::AppHandle,
    debug_manager: State<'_, Mutex<DebugManager>>, debug_pool: State<'_, RwLock<DebugAdapterPool>>,
    name: String, adapter_type: String,
) -> Result<String, String> {
    let pool = debug_pool.read().await;
    let (program, args) = match adapter_type.as_str() {
        "python" => ("DSCODE_PYTHON", vec!["-m".to_string(), "debugpy.adapter".to_string()]),
        "node" => ("DSCODE_NODE_DAP", vec![]),
        _ => return Err("Unsupported debug adapter".into()),
    };
    let executable = std::env::var(program).ok()
        .filter(|value| std::path::Path::new(value).is_absolute())
        .ok_or_else(|| format!("Set {program} to an absolute executable path and restart DSCode."))?;
    pool.register_adapter(adapter_type.clone(), executable, args).await;
    let session_id = {
        let manager = debug_manager
            .lock()
            .map_err(|e| DapError::Io(format!("Failed to acquire debug manager lock: {}", e)))?;
        manager.create_session(name, adapter_type).map_err(|e| e.to_string())?
    };

    let session = {
        let manager = debug_manager
            .lock()
            .map_err(|e| DapError::Io(format!("Failed to acquire debug manager lock: {}", e)))?;
        manager.get_session(&session_id).map_err(|e| e.to_string())?
    };

    let result = async {
        let adapter = pool.create_session(session).await?;
        adapter.initialize().await?;
        Ok::<_, String>(adapter)
    }.await;
    let adapter = match result {
        Ok(adapter) => adapter,
        Err(error) => {
            let _ = pool.stop_session(&session_id).await;
            debug_manager.lock().map_err(|e| e.to_string())?.terminate_session(&session_id)?;
            return Err(error);
        }
    };
    let mut events = adapter.subscribe();
    let id = session_id.clone();
    tauri::async_runtime::spawn(async move {
        use tauri::Manager;
        loop {
            let event = match events.recv().await {
                Ok(event) => event,
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            };
            let state = match event["event"].as_str() {
                Some("stopped") => Some(DebugState::Paused),
                Some("continued") => Some(DebugState::Running),
                Some("terminated") => Some(DebugState::Terminated),
                _ => None,
            };
            if let Some(state) = state {
                if let Ok(manager) = app.state::<Mutex<DebugManager>>().lock() {
                    let _ = manager.update_session_state(&id, state);
                }
            }
            let _ = app.emit("debug-event", json!({"sessionId":id, "event":event}));
            if event["event"] == "terminated" {
                let _ = app.state::<RwLock<DebugAdapterPool>>().read().await.stop_session(&id).await;
                if let Ok(manager) = app.state::<Mutex<DebugManager>>().lock() {
                    let _ = manager.terminate_session(&id);
                }
                break;
            }
        }
    });

    {
        let manager = debug_manager
            .lock()
            .map_err(|e| DapError::Io(format!("Failed to acquire debug manager lock: {}", e)))?;
        manager
            .update_session_state(&session_id, DebugState::Initialized)
            .map_err(|e| e.to_string())?;
    }

    Ok(session_id)
}

#[tauri::command]
pub fn get_debug_session(
    debug_manager: State<Mutex<DebugManager>>, session_id: String,
) -> Result<DebugSession, String> {
    let manager = debug_manager
        .lock()
        .map_err(|e| DapError::Io(format!("Failed to acquire debug manager lock: {}", e)))?;
    manager.get_session(&session_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_debug_sessions(
    debug_manager: State<Mutex<DebugManager>>,
) -> Result<Vec<DebugSession>, String> {
    let manager = debug_manager
        .lock()
        .map_err(|e| DapError::Io(format!("Failed to acquire debug manager lock: {}", e)))?;
    manager.list_sessions().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn start_debugging(
    debug_manager: State<'_, Mutex<DebugManager>>, debug_pool: State<'_, RwLock<DebugAdapterPool>>,
    session_id: String, config: LaunchRequestArguments,
    breakpoints: Option<std::collections::HashMap<String, Vec<SourceBreakpoint>>>,
    path_validator: State<'_, std::sync::Arc<RwLock<dscode_extension_host::PathValidator>>>,
) -> Result<(), String> {
    let validator = path_validator.read().await.clone();
    let config = tokio::task::spawn_blocking(move || -> Result<_, String> {
        validator.validate_file_path(&config.program)?;
        if let Some(cwd) = &config.cwd {
            validator.validate_file_path(cwd)?;
        }
        Ok(config)
    }).await.map_err(|e| e.to_string())??;
    let pool = debug_pool.read().await;
    let adapter = pool.get_adapter(&session_id).await.ok_or("Debug adapter unavailable")?;
    let mut arguments = serde_json::to_value(config).map_err(|e| e.to_string())?;
    if let Some(fields) = arguments.as_object_mut() {
        fields.retain(|_, v| !v.is_null());
    }
    arguments["request"] = json!("launch");
    arguments["console"] = json!("internalConsole");
    arguments["redirectOutput"] = json!(true);

    {
        let manager = debug_manager
            .lock()
            .map_err(|e| DapError::Io(format!("Failed to acquire debug manager lock: {}", e)))?;
        manager
            .update_session_state(&session_id, DebugState::Running)
            .map_err(|e| e.to_string())?;
    }

    adapter.launch_configured(arguments, breakpoints.unwrap_or_default()).await
}

#[tauri::command]
pub async fn debug_inspect(
    debug_pool: State<'_, RwLock<DebugAdapterPool>>, session_id: String,
    command: String, mut arguments: Value,
) -> Result<Value, String> {
    let adapter = debug_pool.read().await.get_adapter(&session_id).await.ok_or("Debug session ended")?;
    if command == "stackTrace" {
        arguments["threadId"] = json!(adapter.thread_id());
    }
    adapter.inspect(&command, arguments).await
}

#[tauri::command]
pub async fn pause_debugging(
    debug_manager: State<'_, Mutex<DebugManager>>, debug_pool: State<'_, RwLock<DebugAdapterPool>>,
    session_id: String,
) -> Result<(), String> {
    let pool = debug_pool.read().await;

    if let Some(adapter) = pool.get_adapter(&session_id).await {
        let thread_id = adapter.thread_id();
        adapter.pause(thread_id).await.map_err(|e| e.to_string())?;
    }

    {
        let manager = debug_manager
            .lock()
            .map_err(|e| DapError::Io(format!("Failed to acquire debug manager lock: {}", e)))?;
        manager.update_session_state(&session_id, DebugState::Paused).map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub async fn continue_debugging(
    debug_manager: State<'_, Mutex<DebugManager>>, debug_pool: State<'_, RwLock<DebugAdapterPool>>,
    session_id: String,
) -> Result<(), String> {
    let pool = debug_pool.read().await;

    if let Some(adapter) = pool.get_adapter(&session_id).await {
        let thread_id = adapter.thread_id();
        adapter.continue_execution(thread_id).await.map_err(|e| e.to_string())?;
    }

    {
        let manager = debug_manager
            .lock()
            .map_err(|e| DapError::Io(format!("Failed to acquire debug manager lock: {}", e)))?;
        manager
            .update_session_state(&session_id, DebugState::Running)
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub async fn stop_debugging(
    debug_manager: State<'_, Mutex<DebugManager>>, debug_pool: State<'_, RwLock<DebugAdapterPool>>,
    session_id: String,
) -> Result<(), String> {
    {
        let pool = debug_pool.read().await;
        if let Some(adapter) = pool.get_adapter(&session_id).await {
            let _ = adapter.disconnect().await;
        }
    }

    {
        let pool = debug_pool.write().await;
        if pool.get_adapter(&session_id).await.is_some() {
            pool.stop_session(&session_id).await?;
        }
    }

    {
        let manager = debug_manager
            .lock()
            .map_err(|e| DapError::Io(format!("Failed to acquire debug manager lock: {}", e)))?;
        manager.terminate_session(&session_id).map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub async fn step_over(
    _debug_manager: State<'_, Mutex<DebugManager>>,
    debug_pool: State<'_, RwLock<DebugAdapterPool>>, session_id: String,
) -> Result<(), String> {
    let pool = debug_pool.read().await;

    if let Some(adapter) = pool.get_adapter(&session_id).await {
        let thread_id = adapter.thread_id();
        adapter.next(thread_id).await.map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub async fn step_into(
    _debug_manager: State<'_, Mutex<DebugManager>>,
    debug_pool: State<'_, RwLock<DebugAdapterPool>>, session_id: String,
) -> Result<(), String> {
    let pool = debug_pool.read().await;

    if let Some(adapter) = pool.get_adapter(&session_id).await {
        let thread_id = adapter.thread_id();
        adapter.step_in(thread_id).await.map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub async fn step_out(
    _debug_manager: State<'_, Mutex<DebugManager>>,
    debug_pool: State<'_, RwLock<DebugAdapterPool>>, session_id: String,
) -> Result<(), String> {
    let pool = debug_pool.read().await;

    if let Some(adapter) = pool.get_adapter(&session_id).await {
        let thread_id = adapter.thread_id();
        adapter.step_out(thread_id).await.map_err(|e| e.to_string())?;
    }

    Ok(())
}

#[tauri::command]
pub async fn set_breakpoints(
    debug_pool: State<'_, RwLock<DebugAdapterPool>>, session_id: Option<String>,
    debug_manager: State<'_, Mutex<DebugManager>>, file_path: String,
    breakpoints: Vec<SourceBreakpoint>,
) -> Result<(), String> {
    if let Some(id) = session_id {
        if let Some(adapter) = debug_pool.read().await.get_adapter(&id).await {
            adapter.set_breakpoints(json!({"path":file_path}), breakpoints.clone()).await?;
        }
    }
    let manager = debug_manager
        .lock()
        .map_err(|e| DapError::Io(format!("Failed to acquire debug manager lock: {}", e)))?;
    manager.set_breakpoints(file_path, breakpoints).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_breakpoints(
    debug_manager: State<Mutex<DebugManager>>, file_path: String,
) -> Result<Vec<Breakpoint>, String> {
    let manager = debug_manager
        .lock()
        .map_err(|e| DapError::Io(format!("Failed to acquire debug manager lock: {}", e)))?;
    manager.get_breakpoints(&file_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_breakpoints(
    debug_manager: State<Mutex<DebugManager>>, file_path: String,
) -> Result<(), String> {
    let manager = debug_manager
        .lock()
        .map_err(|e| DapError::Io(format!("Failed to acquire debug manager lock: {}", e)))?;
    manager.clear_breakpoints(&file_path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_all_breakpoints(
    debug_manager: State<Mutex<DebugManager>>,
) -> Result<std::collections::HashMap<String, Vec<Breakpoint>>, String> {
    let manager = debug_manager
        .lock()
        .map_err(|e| DapError::Io(format!("Failed to acquire debug manager lock: {}", e)))?;
    manager.get_all_breakpoints().map_err(|e| e.to_string())
}
