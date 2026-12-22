#[derive(serde::Serialize)]
pub struct WorkspaceInfo {
    version: &'static str,
    platform: &'static str,
    arch: &'static str,
}

#[tauri::command]
pub fn workspace_info() -> WorkspaceInfo {
    WorkspaceInfo {
        version: env!("CARGO_PKG_VERSION"),
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    }
}
