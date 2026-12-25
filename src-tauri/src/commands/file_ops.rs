use dscode_core::CoreError;
use dscode_extension_host::PathValidator;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

#[derive(Debug, Serialize, Deserialize)]
pub struct FileNode {
    pub name: String,
    pub path: String,
    pub node_type: String,
    pub children: Option<Vec<FileNode>>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct FileSearchResult {
    pub name: String,
    pub path: String,
    pub node_type: String,
}

fn validate_path_sync(
    path: &str, validator: &PathValidator,
) -> Result<std::path::PathBuf, CoreError> {
    validator.validate_file_path(path).map_err(CoreError::PathResolution)
}

#[tauri::command]
pub async fn read_file(
    path: String, path_validator: tauri::State<'_, Arc<RwLock<PathValidator>>>,
) -> Result<String, String> {
    let validator = path_validator.read().await;
    let validated = validate_path_sync(&path, &validator).map_err(|e| e.to_string())?;
    let path_str = validated.to_string_lossy().to_string();
    drop(validator);
    tokio::task::spawn_blocking(move || {
        fs::read_to_string(&path_str).map_err(|e| PathValidator::sanitize_error(&format!("{}", e)))
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn write_file(
    path: String, content: String, path_validator: tauri::State<'_, Arc<RwLock<PathValidator>>>,
) -> Result<(), String> {
    let validator = path_validator.read().await;
    let validated = validate_path_sync(&path, &validator).map_err(|e| e.to_string())?;
    let path_str = validated.to_string_lossy().to_string();
    drop(validator);
    tokio::task::spawn_blocking(move || {
        let new_file = !Path::new(&path_str).exists();
        fs::write(&path_str, content).map_err(|e| PathValidator::sanitize_error(&format!("{}", e)))?;
        if new_file || Path::new(&path_str).file_name().is_some_and(|n| n == ".gitignore" || n == ".ignore") {
            invalidate_file_index();
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn list_directory(
    path: String, path_validator: tauri::State<'_, Arc<RwLock<PathValidator>>>,
) -> Result<Vec<String>, String> {
    let validator = path_validator.read().await;
    let validated = validate_path_sync(&path, &validator).map_err(|e| e.to_string())?;
    let path_str = validated.to_string_lossy().to_string();
    drop(validator);
    tokio::task::spawn_blocking(move || {
        let entries = fs::read_dir(&path_str)
            .map_err(|e| PathValidator::sanitize_error(&format!("{}", e)))?;
        let mut files = Vec::new();
        for entry in entries.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                files.push(name.to_string());
            }
        }
        Ok(files)
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn read_directory_tree(
    path: String, max_depth: Option<u32>,
    path_validator: tauri::State<'_, Arc<RwLock<PathValidator>>>,
) -> Result<Vec<FileNode>, String> {
    let validator = path_validator.read().await;
    let validated = validate_path_sync(&path, &validator).map_err(|e| e.to_string())?;
    let path_str = validated.to_string_lossy().to_string();
    drop(validator);
    tokio::task::spawn_blocking(move || {
        let max_depth = max_depth.unwrap_or(3);
        read_dir_recursive(&path_str, 0, max_depth).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn read_directory(
    path: String, path_validator: tauri::State<'_, Arc<RwLock<PathValidator>>>,
) -> Result<Vec<FileNode>, String> {
    let validator = path_validator.read().await;
    let validated = validate_path_sync(&path, &validator).map_err(|e| e.to_string())?;
    let path_str = validated.to_string_lossy().to_string();
    drop(validator);
    tokio::task::spawn_blocking(move || {
        let entries = fs::read_dir(&path_str)
            .map_err(|e| PathValidator::sanitize_error(&format!("{}", e)))?;
        let mut nodes = Vec::new();
        for entry in entries.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                if name.starts_with('.') || name == "node_modules" || name == "target" {
                    continue;
                }
                let is_dir = entry_is_directory(&entry);
                let node = FileNode {
                    name: name.to_string(),
                    path: Path::new(&path).join(name).to_string_lossy().into_owned(),
                    node_type: if is_dir { "directory".to_string() } else { "file".to_string() },
                    children: None,
                };
                nodes.push(node);
            }
        }
        sort_nodes(&mut nodes);
        Ok(nodes)
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

fn entry_is_directory(entry: &fs::DirEntry) -> bool {
    match entry.file_type() {
        Ok(kind) if !kind.is_symlink() => kind.is_dir(),
        _ => entry.path().is_dir(),
    }
}

fn sort_nodes(nodes: &mut [FileNode]) {
    nodes.sort_by_cached_key(|node| (node.node_type != "directory", node.name.to_lowercase()));
}

fn read_dir_recursive(
    path: &str, current_depth: u32, max_depth: u32,
) -> Result<Vec<FileNode>, CoreError> {
    if current_depth >= max_depth {
        return Ok(Vec::new());
    }

    let entries = fs::read_dir(path).map_err(CoreError::from)?;

    let mut nodes = Vec::new();

    for entry in entries.flatten() {
        if let Some(name) = entry.file_name().to_str() {
            if name.starts_with('.') || name == "node_modules" || name == "target" {
                continue;
            }

            let path_str = entry.path().to_string_lossy().into_owned();
            let is_dir = entry_is_directory(&entry);
            let node = FileNode {
                name: name.to_string(),
                node_type: if is_dir { "directory".to_string() } else { "file".to_string() },
                children: if is_dir {
                    Some(
                        read_dir_recursive(&path_str, current_depth + 1, max_depth)
                            .unwrap_or_default(),
                    )
                } else {
                    None
                },
                path: path_str,
            };

            nodes.push(node);
        }
    }

    sort_nodes(&mut nodes);

    Ok(nodes)
}

#[tauri::command]
pub async fn get_file_language(path: String) -> Result<String, String> {
    let extension = Path::new(&path).extension().and_then(|ext| ext.to_str()).unwrap_or("");

    let language = match extension {
        "rs" => "rust",
        "js" | "mjs" => "javascript",
        "ts" => "typescript",
        "jsx" => "javascript",
        "tsx" => "typescript",
        "py" => "python",
        "go" => "go",
        "java" => "java",
        "c" => "c",
        "cpp" | "cc" | "cxx" => "cpp",
        "h" | "hpp" => "cpp",
        "cs" => "csharp",
        "rb" => "ruby",
        "php" => "php",
        "swift" => "swift",
        "kt" => "kotlin",
        "scala" => "scala",
        "sh" | "bash" => "shell",
        "json" => "json",
        "xml" => "xml",
        "html" | "htm" => "html",
        "css" => "css",
        "scss" | "sass" => "scss",
        "md" | "markdown" => "markdown",
        "yaml" | "yml" => "yaml",
        "toml" => "toml",
        "sql" => "sql",
        _ => "plaintext",
    };

    Ok(language.to_string())
}

#[tauri::command]
pub async fn start_watching_file(app_handle: tauri::AppHandle, path: String) -> Result<(), String> {
    crate::watcher::watch_file(app_handle, path)
}

#[tauri::command]
pub async fn stop_watching_file(app_handle: tauri::AppHandle, path: String) -> Result<(), String> {
    crate::watcher::unwatch_file(app_handle, path)
}

#[tauri::command]
pub async fn create_file(
    path: String, path_validator: tauri::State<'_, Arc<RwLock<PathValidator>>>,
) -> Result<(), String> {
    let validator = path_validator.read().await;
    let validated = validate_path_sync(&path, &validator).map_err(|e| e.to_string())?;
    let path_str = validated.to_string_lossy().to_string();
    drop(validator);
    tokio::task::spawn_blocking(move || {
        if Path::new(&path_str).exists() {
            return Err("File already exists".to_string());
        }
        if let Some(parent) = Path::new(&path_str).parent() {
            fs::create_dir_all(parent)
                .map_err(|e| PathValidator::sanitize_error(&format!("{}", e)))?;
        }
        fs::File::create_new(&path_str).map(|_| invalidate_file_index()).map_err(|e| PathValidator::sanitize_error(&format!("{}", e)))
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn create_folder(
    path: String, path_validator: tauri::State<'_, Arc<RwLock<PathValidator>>>,
) -> Result<(), String> {
    let validator = path_validator.read().await;
    let validated = validate_path_sync(&path, &validator).map_err(|e| e.to_string())?;
    let path_str = validated.to_string_lossy().to_string();
    drop(validator);
    tokio::task::spawn_blocking(move || {
        if Path::new(&path_str).exists() {
            return Err("Folder already exists".to_string());
        }
        fs::create_dir_all(&path_str).map_err(|e| PathValidator::sanitize_error(&format!("{}", e)))
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn delete_file(
    path: String, path_validator: tauri::State<'_, Arc<RwLock<PathValidator>>>,
) -> Result<(), String> {
    let validator = path_validator.read().await;
    let validated = validate_path_sync(&path, &validator).map_err(|e| e.to_string())?;
    let path_str = validated.to_string_lossy().to_string();
    drop(validator);
    tokio::task::spawn_blocking(move || {
        if !Path::new(&path_str).exists() {
            return Err("File does not exist".to_string());
        }
        if Path::new(&path_str).is_dir() {
            return Err("Path is a directory, not a file".to_string());
        }
        fs::remove_file(&path_str).inspect(|_| invalidate_file_index()).map_err(|e| PathValidator::sanitize_error(&format!("{}", e)))
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn delete_folder(
    path: String, path_validator: tauri::State<'_, Arc<RwLock<PathValidator>>>,
) -> Result<(), String> {
    let validator = path_validator.read().await;
    let validated = validate_path_sync(&path, &validator).map_err(|e| e.to_string())?;
    let path_str = validated.to_string_lossy().to_string();
    drop(validator);
    tokio::task::spawn_blocking(move || {
        if !Path::new(&path_str).exists() {
            return Err("Folder does not exist".to_string());
        }
        if !Path::new(&path_str).is_dir() {
            return Err("Path is not a directory".to_string());
        }
        fs::remove_dir_all(&path_str).inspect(|_| invalidate_file_index()).map_err(|e| PathValidator::sanitize_error(&format!("{}", e)))
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn rename_path(
    old_path: String, new_path: String,
    path_validator: tauri::State<'_, Arc<RwLock<PathValidator>>>,
) -> Result<(), String> {
    let validator = path_validator.read().await;
    let validated_old = validate_path_sync(&old_path, &validator).map_err(|e| e.to_string())?;
    let validated_new = validate_path_sync(&new_path, &validator).map_err(|e| e.to_string())?;
    let old_str = validated_old.to_string_lossy().to_string();
    let new_str = validated_new.to_string_lossy().to_string();
    drop(validator);
    tokio::task::spawn_blocking(move || {
        if !Path::new(&old_str).exists() {
            return Err("Path does not exist".to_string());
        }
        if Path::new(&new_str).exists() {
            return Err("Destination path already exists".to_string());
        }
        fs::rename(&old_str, &new_str).inspect(|_| invalidate_file_index()).map_err(|e| PathValidator::sanitize_error(&format!("{}", e)))
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

struct IndexedFile {
    relative: String,
    key: String,
}

struct FileIndex {
    generation: u64,
    root: std::path::PathBuf,
    files: Option<Arc<Vec<IndexedFile>>>,
    built: Instant,
}

static FILE_INDEX: tokio::sync::Mutex<Option<FileIndex>> = tokio::sync::Mutex::const_new(None);
static GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub(crate) fn invalidate_file_index() {
    GENERATION.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
}

fn walk_files(root: &Path) -> impl Iterator<Item = IndexedFile> + '_ {
    ignore::WalkBuilder::new(root)
        .require_git(false)
        .filter_entry(|entry| {
            entry.depth() == 0 || !matches!(entry.file_name().to_str(), Some("node_modules" | "target"))
        })
        .build()
        .flatten()
        .filter(|entry| entry.file_type().is_some_and(|kind| kind.is_file()))
        .filter_map(move |entry| {
            let relative = entry.path().strip_prefix(root).ok()?.to_str()?.to_owned();
            let key = relative.replace('\\', "/").to_lowercase();
            Some(IndexedFile { relative, key })
        })
}

fn best_matches<T: std::borrow::Borrow<IndexedFile>>(
    files: impl Iterator<Item = T>, root: &Path, query: &str, max: usize,
) -> Vec<FileSearchResult> {
    let mut best = std::collections::BinaryHeap::new();
    for file in files {
        let file = file.borrow();
        let name = file.key.rsplit('/').next().unwrap_or_default();
        let score = if name == query {
            0
        } else if name.starts_with(query) {
            1
        } else if name.contains(query) {
            2
        } else if file.key.contains(query) {
            3
        } else {
            let mut chars = name.chars();
            if !query.chars().all(|c| chars.any(|candidate| c == candidate)) {
                continue;
            }
            4
        };
        let candidate = (score, file.relative.len(), &file.relative);
        if best.len() < max || best.peek().is_some_and(|(s, len, path)| candidate < (*s, *len, path)) {
            best.push((score, file.relative.len(), file.relative.clone()));
            if best.len() > max {
                best.pop();
            }
        }
    }
    best.into_sorted_vec().into_iter().map(|(_, _, relative)| FileSearchResult {
        name: Path::new(&relative).file_name().unwrap_or_default().to_string_lossy().into_owned(),
        path: root.join(relative).to_string_lossy().into_owned(),
        node_type: "file".into(),
    }).collect()
}

#[tauri::command]
pub async fn search_files(
    query: String, root_path: String, max_results: Option<usize>,
    path_validator: tauri::State<'_, Arc<RwLock<PathValidator>>>,
) -> Result<Vec<FileSearchResult>, String> {
    let validator = path_validator.read().await.clone();
    let max = max_results.unwrap_or(100).min(1000);
    let query = query.replace('\\', "/").to_lowercase();
    let input = root_path.clone();
    let root = tokio::task::spawn_blocking(move || validator.validate_file_path(&input))
        .await.map_err(|e| e.to_string())??;
    let mut cache = FILE_INDEX.lock().await;
    let generation = GENERATION.load(std::sync::atomic::Ordering::Relaxed);
    let files = match cache.as_ref() {
        Some(index) if index.generation == generation && index.root == root && index.built.elapsed() < Duration::from_secs(30) => {
            index.files.clone()
        }
        _ => {
            let folder = root.clone();
            let files = tokio::task::spawn_blocking(move || {
                let mut files = Vec::new();
                let mut bytes = 0;
                for file in walk_files(&folder) {
                    bytes += file.relative.capacity() + file.key.capacity() + std::mem::size_of::<IndexedFile>();
                    if bytes > 48 * 1024 * 1024 {
                        return None;
                    }
                    files.push(file);
                }
                Some(Arc::new(files))
            }).await.map_err(|e| e.to_string())?;
            *cache = Some(FileIndex { generation, root: root.clone(), files: files.clone(), built: Instant::now() });
            files
        }
    };
    drop(cache);
    tokio::task::spawn_blocking(move || match files {
        Some(files) => best_matches(files.iter(), Path::new(&root_path), &query, max),
        None => best_matches(walk_files(&root), Path::new(&root_path), &query, max),
    })
        .await.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explorer_orders_directories_first_and_ignores_build_output() {
        let root = tempfile::tempdir().unwrap();
        for name in ["target", "Zebra", "alpha", "node_modules"] {
            fs::create_dir(root.path().join(name)).unwrap();
        }
        for name in [".hidden", "Bravo.txt", "a.txt"] {
            fs::write(root.path().join(name), "").unwrap();
        }
        let nodes = read_dir_recursive(root.path().to_str().unwrap(), 0, 2).unwrap();
        let names: Vec<_> = nodes.iter().map(|node| node.name.as_str()).collect();
        assert_eq!(names, ["alpha", "Zebra", "a.txt", "Bravo.txt"]);
        assert!(nodes[0].children.is_some());
        assert!(nodes[2].children.is_none());
    }

    #[test]
    #[ignore = "manual cached Quick Open timing"]
    fn quick_open_cached_latency() {
        let files = (0..100_000).map(|i| {
            let relative = format!("packages/project-{}/src/module-{i}.ts", i % 500);
            IndexedFile { key: relative.clone(), relative }
        }).collect::<Vec<_>>();
        let mut times = Vec::new();
        for query in ["mod", "module-12", "mdl", "src/module", "missing"].into_iter().cycle().take(50) {
            let start = Instant::now();
            let results = best_matches(files.iter(), Path::new("repo"), query, 100);
            times.push(start.elapsed());
            assert_eq!(results.len(), if query == "missing" { 0 } else { 100 });
        }
        times.sort_unstable();
        println!("100k cached paths, 50 queries: median {:?}, p95 {:?}", times[24], times[47]);
    }

    #[test]
    fn quick_open_ranks_and_limits_results_after_matching() {
        let files = ["src/main/foo.rs", "main.rs", "domain.rs", "main", "my_app_init_new.rs"]
            .map(|path| IndexedFile { relative: path.into(), key: path.into() });
        let found = best_matches(files.iter(), Path::new("repo"), "main", 3);
        assert_eq!(found.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), ["main", "main.rs", "domain.rs"]);
        assert_eq!(best_matches(files.iter(), Path::new("repo"), "main", 5).len(), 5);
        assert_eq!(best_matches(files.iter(), Path::new("repo"), "src/main", 1)[0].name, "foo.rs");
    }
}
