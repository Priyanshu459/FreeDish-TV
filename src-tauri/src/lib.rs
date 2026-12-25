mod sidecar;

use std::time::Duration;
use tauri::Manager;

use crate::sidecar::SidecarState;

#[tauri::command]
async fn get_backend_url(state: tauri::State<'_, SidecarState>) -> Result<String, String> {
    state.wait_ready(Duration::from_secs(15)).await
}

#[tauri::command]
async fn get_backend_token(state: tauri::State<'_, SidecarState>) -> Result<String, String> {
    Ok(state.token().to_string())
}

pub fn run() {
    let app = tauri::Builder::default()
        .setup(|app| {
            let sidecar_state = SidecarState::spawn(app.package_info().version.to_string())
                .map_err(|err| -> Box<dyn std::error::Error> { err.into() })?;
            app.manage(sidecar_state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_backend_url, get_backend_token])
        .build(tauri::generate_context!())
        .expect("error while building FreeDish TV application");

    app.run(|app_handle, event| match event {
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } if label == "main" => {
            if let Some(state) = app_handle.try_state::<SidecarState>() {
                state.shutdown();
            }
            app_handle.exit(0);
        }
        tauri::RunEvent::Exit => {
            if let Some(state) = app_handle.try_state::<SidecarState>() {
                state.shutdown();
            }
        }
        _ => {}
    });
}
