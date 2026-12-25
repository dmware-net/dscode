#[tauri::command]
pub fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[derive(serde::Deserialize)]
struct Release {
    tag_name: String,
    assets: Vec<Asset>,
}

#[derive(serde::Deserialize)]
struct Asset {
    name: String,
}

#[derive(serde::Serialize)]
pub struct UpdateStatus {
    latest: String,
    newer: bool,
    setup: bool,
    msi: bool,
}

fn compare_release(current: &str, release: Release) -> Result<UpdateStatus, String> {
    let tag = release.tag_name.strip_prefix('v').unwrap_or(&release.tag_name);
    let latest = semver::Version::parse(tag).map_err(|e| e.to_string())?;
    if !latest.pre.is_empty() {
        return Err("Expected a stable release".into());
    }
    let installed = semver::Version::parse(current).map_err(|e| e.to_string())?;
    let has = |suffix: &str| release.assets.iter().any(|asset| asset.name.ends_with(suffix));
    Ok(UpdateStatus {
        latest: latest.to_string(),
        newer: latest.cmp_precedence(&installed).is_gt(),
        setup: has("_x64-setup.exe"),
        msi: has("_x64_en-US.msi"),
    })
}

#[tauri::command]
pub async fn check_app_update() -> Result<UpdateStatus, String> {
    let release = reqwest::Client::builder()
        .user_agent(concat!("DSCode/", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?
        .get("https://api.github.com/repos/dmware-net/dscode/releases/latest")
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| e.to_string())?
        .json::<Release>()
        .await
        .map_err(|e| e.to_string())?;
    compare_release(&get_app_version(), release)
}

#[tauri::command]
pub async fn open_app_releases() -> Result<(), String> {
    open_page("https://github.com/dmware-net/dscode/releases/latest")
}

#[tauri::command]
pub async fn open_clowd_download() -> Result<(), String> {
    open_page("https://github.com/local-llm-net/clowd/releases/latest")
}

fn open_page(url: &'static str) -> Result<(), String> {
    #[cfg(windows)]
    let opener = std::env::var_os("SystemRoot")
        .map(std::path::PathBuf::from)
        .ok_or("Missing Windows directory")?
        .join("explorer.exe");
    #[cfg(target_os = "macos")]
    let opener = "/usr/bin/open";
    #[cfg(not(any(windows, target_os = "macos")))]
    let opener = "xdg-open";
    tokio::process::Command::new(opener).arg(url).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_updates_use_semver_and_report_available_packages() {
        let release = |tag: &str| Release {
            tag_name: tag.into(),
            assets: vec![Asset { name: "DSCode_0.10.0_x64-setup.exe".into() }],
        };
        let status = compare_release("0.9.9", release("v0.10.0")).unwrap();
        assert!(status.newer && status.setup && !status.msi);
        assert!(!compare_release("0.10.0", release("v0.10.0")).unwrap().newer);
        assert!(!compare_release("0.11.0", release("v0.10.0")).unwrap().newer);
        assert!(compare_release("0.1.0", release("v0.10.0-beta")).is_err());
        assert!(compare_release("0.1.0", release("invalid")).is_err());
    }
}
