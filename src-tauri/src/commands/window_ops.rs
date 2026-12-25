use std::sync::Arc;
use tokio::sync::RwLock;
use tracing::info;

use tauri::{AppHandle, Manager, State, Window};

use crate::session::SessionManager;

#[cfg(windows)]
fn set_background_memory(window: &tauri::WebviewWindow, hidden: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows_core::Interface;
    let _ = window.with_webview(move |view| unsafe {
        let Ok(core) = view.controller().CoreWebView2() else { return };
        let Ok(core) = core.cast::<ICoreWebView2_19>() else { return };
        let level = if hidden {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
        } else {
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
        };
        if let Err(error) = core.SetMemoryUsageTargetLevel(level) {
            tracing::debug!("WebView2 memory target unavailable: {error}");
        }
    });
}

/// Hide window instead of closing it - enables instant "reopening"
#[tauri::command]
pub fn minimize_to_tray(window: Window) -> Result<(), String> {
    window.hide().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    if let Some(webview) = window.get_webview_window(window.label()) {
        set_background_memory(&webview, true);
    }
    info!("[WindowPersistence] Window hidden");
    Ok(())
}

/// Show hidden window - instant since process is already running
#[tauri::command]
pub fn restore_from_tray(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        #[cfg(windows)]
        set_background_memory(&window, false);
        window.show().map_err(|e| e.to_string())?;
        window.unminimize().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        info!("[WindowPersistence] Window restored");
    }
    Ok(())
}

/// Check if window is visible
#[tauri::command]
pub fn is_window_visible(window: Window) -> Result<bool, String> {
    window.is_visible().map_err(|e| e.to_string())
}

/// Respond to a pending window message prompt
#[tauri::command]
pub async fn window_message_action(
    session: State<'_, Arc<RwLock<SessionManager>>>, request_id: String, action: Option<String>,
) -> Result<(), String> {
    let session = session.read().await;
    session.resolve_window_message(&request_id, action).await
}

/// Resolve a pending quick pick request
#[tauri::command]
pub async fn window_quick_pick_select(
    session: State<'_, Arc<RwLock<SessionManager>>>, request_id: String,
    selection: Option<serde_json::Value>,
) -> Result<(), String> {
    let session = session.read().await;
    session.resolve_quick_pick(&request_id, selection).await
}

/// Resolve a pending input box request
#[tauri::command]
pub async fn window_input_box_submit(
    session: State<'_, Arc<RwLock<SessionManager>>>, request_id: String, value: Option<String>,
) -> Result<(), String> {
    let session = session.read().await;
    session.resolve_input_box(&request_id, value).await
}

/// Resolve a pending execute command request
#[tauri::command]
pub async fn window_execute_command_result(
    session: State<'_, Arc<RwLock<SessionManager>>>, request_id: String,
    result: Option<serde_json::Value>,
) -> Result<(), String> {
    let session = session.read().await;
    session.resolve_execute_command(&request_id, result).await
}
