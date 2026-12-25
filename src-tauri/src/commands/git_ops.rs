use git2::{BranchType, DiffOptions, IndexAddOption, Repository, Signature, Status, StatusOptions};
use serde::{Deserialize, Serialize};
use std::path::{Component, Path};
use thiserror::Error;

/// Git operation errors with proper context
#[derive(Error, Debug)]
pub enum GitError {
    #[error("Not a git repository: {0}")]
    NotARepository(#[from] git2::Error),

    #[error("Invalid file path: {reason}")]
    InvalidPath { reason: String },

    #[error("Git identity not configured. Please run: git config --global user.name \"Your Name\" && git config --global user.email \"your@email.com\"")]
    IdentityNotConfigured,

    #[error("Task execution failed: {0}")]
    TaskFailed(String),

    #[error("Operation failed: {0}")]
    OperationFailed(String),
}

impl From<GitError> for String {
    fn from(err: GitError) -> Self {
        err.to_string()
    }
}

/// Validates that a file path is safe (relative, no traversal)
fn validate_file_path(file_path: &str) -> Result<(), GitError> {
    let path = Path::new(file_path);

    // Reject absolute paths
    if path.has_root() {
        return Err(GitError::InvalidPath { reason: "Absolute paths are not allowed".to_string() });
    }

    // Reject paths with parent directory components (..)
    for component in path.components() {
        match component {
            Component::ParentDir => {
                return Err(GitError::InvalidPath {
                    reason: "Path traversal (..) is not allowed".to_string(),
                });
            }
            Component::Prefix(_) => {
                return Err(GitError::InvalidPath {
                    reason: "Windows path prefixes are not allowed".to_string(),
                });
            }
            _ => {}
        }
    }

    // Reject empty paths
    if file_path.is_empty() {
        return Err(GitError::InvalidPath { reason: "Empty path is not allowed".to_string() });
    }

    Ok(())
}

/// Validates branch name to prevent injection
fn validate_branch_name(name: &str) -> Result<(), GitError> {
    // Git branch names cannot contain: space, ~, ^, :, ?, *, [, \, control chars
    // They also cannot start with - or end with .lock
    let invalid_chars = [' ', '~', '^', ':', '?', '*', '[', '\\', '\x7f'];

    if name.is_empty() {
        return Err(GitError::InvalidPath { reason: "Branch name cannot be empty".to_string() });
    }

    if name.starts_with('-') {
        return Err(GitError::InvalidPath {
            reason: "Branch name cannot start with '-'".to_string(),
        });
    }

    if name.ends_with(".lock") {
        return Err(GitError::InvalidPath {
            reason: "Branch name cannot end with '.lock'".to_string(),
        });
    }

    if name.contains("..") {
        return Err(GitError::InvalidPath {
            reason: "Branch name cannot contain '..'".to_string(),
        });
    }

    for ch in invalid_chars.iter() {
        if name.contains(*ch) {
            return Err(GitError::InvalidPath {
                reason: format!("Branch name cannot contain '{}'", ch),
            });
        }
    }

    // Check for control characters
    if name.chars().any(|c| c.is_control()) {
        return Err(GitError::InvalidPath {
            reason: "Branch name cannot contain control characters".to_string(),
        });
    }

    Ok(())
}

/// Gets the git signature, returning an error if not configured
fn get_signature(repo: &Repository) -> Result<Signature<'static>, GitError> {
    repo.signature().map_err(|_| GitError::IdentityNotConfigured)
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GitStatus {
    pub branch: String,
    pub changes: Vec<GitChange>,
    pub ahead: usize,
    pub behind: usize,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GitChange {
    pub path: String,
    pub status: String,
    pub staged: bool,
}

#[tauri::command]
pub async fn git_status(repo_path: String) -> Result<GitStatus, String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        // Get current branch
        let branch = match repo.head() {
            Ok(head) => head.shorthand().unwrap_or("HEAD").to_owned(),
            Err(e) if e.code() == git2::ErrorCode::UnbornBranch => repo
                .find_reference("HEAD").map_err(GitError::from)?
                .symbolic_target().unwrap_or("HEAD").trim_start_matches("refs/heads/").to_owned(),
            Err(e) => return Err(e.to_string()),
        };

        // Get status of files
        let mut opts = StatusOptions::new();
        opts.include_untracked(true);
        opts.recurse_untracked_dirs(true);

        let statuses = repo.statuses(Some(&mut opts)).map_err(GitError::from)?;

        let mut changes = Vec::new();
        for entry in statuses.iter() {
            let status = entry.status();
            let Some(path) = entry.path() else { continue };
            let index = Status::INDEX_NEW | Status::INDEX_MODIFIED | Status::INDEX_DELETED
                | Status::INDEX_RENAMED | Status::INDEX_TYPECHANGE;
            for (staged, flags) in [(true, status & index), (false, status & !index)] {
                let status = get_status_string(flags);
                if !status.is_empty() {
                    changes.push(GitChange { path: path.to_owned(), status, staged });
                }
            }
        }

        // Get ahead/behind count
        let (ahead, behind) = get_ahead_behind(&repo, &branch);

        Ok(GitStatus { branch, changes, ahead, behind })
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

fn get_status_string(status: Status) -> String {
    if status.contains(Status::INDEX_NEW) || status.contains(Status::WT_NEW) {
        "added".to_string()
    } else if status.intersects(Status::INDEX_MODIFIED | Status::WT_MODIFIED | Status::INDEX_TYPECHANGE | Status::WT_TYPECHANGE) {
        "modified".to_string()
    } else if status.contains(Status::INDEX_DELETED) || status.contains(Status::WT_DELETED) {
        "deleted".to_string()
    } else if status.contains(Status::INDEX_RENAMED) || status.contains(Status::WT_RENAMED) {
        "renamed".to_string()
    } else if status.contains(Status::CONFLICTED) {
        "conflicted".to_string()
    } else {
        String::new()
    }
}

fn head_tree(repo: &Repository) -> Result<Option<git2::Tree<'_>>, GitError> {
    match repo.head() {
        Ok(head) => Ok(Some(head.peel_to_tree()?)),
        Err(e) if e.code() == git2::ErrorCode::UnbornBranch => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn get_ahead_behind(repo: &Repository, branch_name: &str) -> (usize, usize) {
    let local_branch = match repo.find_branch(branch_name, git2::BranchType::Local) {
        Ok(b) => b,
        Err(_) => return (0, 0),
    };

    let upstream = match local_branch.upstream() {
        Ok(u) => u,
        Err(_) => return (0, 0),
    };

    let local_oid = match local_branch.get().target() {
        Some(oid) => oid,
        None => return (0, 0),
    };

    let upstream_oid = match upstream.get().target() {
        Some(oid) => oid,
        None => return (0, 0),
    };

    match repo.graph_ahead_behind(local_oid, upstream_oid) {
        Ok((ahead, behind)) => (ahead, behind),
        Err(_) => (0, 0),
    }
}

// Commit operations
#[tauri::command]
pub async fn git_commit(repo_path: String, message: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        // Get signature - fail if not configured (no silent fallback)
        let sig = get_signature(&repo)?;

        // Get the index and write it as a tree
        let mut index = repo.index().map_err(GitError::from)?;
        let tree_id = index.write_tree().map_err(GitError::from)?;
        let tree = repo.find_tree(tree_id).map_err(GitError::from)?;

        // Get the parent commit
        let parent_commit = match repo.head() {
            Ok(head) => {
                let oid = head
                    .target()
                    .ok_or_else(|| GitError::OperationFailed("HEAD has no target".to_string()))?;
                Some(repo.find_commit(oid).map_err(GitError::from)?)
            }
            Err(_) => None,
        };

        // Create the commit
        let commit_oid = if let Some(parent) = parent_commit {
            repo.commit(Some("HEAD"), &sig, &sig, &message, &tree, &[&parent])
        } else {
            // Initial commit
            repo.commit(Some("HEAD"), &sig, &sig, &message, &tree, &[])
        }
        .map_err(GitError::from)?;

        Ok(commit_oid.to_string())
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

// Stage/Unstage operations
#[tauri::command]
pub async fn git_stage_file(repo_path: String, file_path: String) -> Result<(), String> {
    // Validate file path before any git operations
    validate_file_path(&file_path)?;

    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        let mut index = repo.index().map_err(GitError::from)?;
        let file = Path::new(&file_path);
        if repo.status_file(file).map_err(GitError::from)?.contains(Status::WT_DELETED) {
            index.remove_path(file).map_err(GitError::from)?;
        } else {
            index.add_path(file).map_err(GitError::from)?;
        }
        index.write().map_err(GitError::from)?;

        Ok(())
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

#[tauri::command]
pub async fn git_unstage_file(repo_path: String, file_path: String) -> Result<(), String> {
    // Validate file path before any git operations
    validate_file_path(&file_path)?;

    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        let file = Path::new(&file_path);
        let mut index = repo.index().map_err(GitError::from)?;
        let mut original = git2::Index::new().map_err(GitError::from)?;
        if let Some(tree) = head_tree(&repo)? {
            original.read_tree(&tree).map_err(GitError::from)?;
        }
        if let Some(entry) = original.get_path(file, 0) {
            index.add(&entry).map_err(GitError::from)?;
        } else {
            index.remove_path(file).map_err(GitError::from)?;
        }
        index.write().map_err(GitError::from)?;

        Ok(())
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

#[tauri::command]
pub async fn git_stage_all(repo_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        let mut index = repo.index().map_err(GitError::from)?;
        index.add_all(["*"].iter(), IndexAddOption::DEFAULT, None).map_err(GitError::from)?;
        index.write().map_err(GitError::from)?;

        Ok(())
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

#[tauri::command]
pub async fn git_diff_sources(repo_path: String, file_path: String, staged: bool) -> Result<(String, String), String> {
    validate_file_path(&file_path)?;
    tokio::task::spawn_blocking(move || -> Result<_, GitError> {
        let repo = Repository::discover(repo_path)?;
        let file = Path::new(&file_path);
        let read = |oid| -> Result<String, GitError> {
            let blob = repo.find_blob(oid)?;
            if blob.is_binary() {
                return Err(GitError::OperationFailed("Binary file".into()));
            }
            String::from_utf8(blob.content().to_vec()).map_err(|e| GitError::OperationFailed(e.to_string()))
        };
        let index = repo.index()?.get_path(file, 0).map(|entry| read(entry.id)).transpose()?.unwrap_or_default();
        if staged {
            let mut old = String::new();
            if let Some(tree) = head_tree(&repo)? {
                match tree.get_path(file) {
                    Ok(entry) => old = read(entry.id())?,
                    Err(e) if e.code() == git2::ErrorCode::NotFound => {}
                    Err(e) => return Err(e.into()),
                }
            }
            Ok((old, index))
        } else {
            let root = repo.workdir().ok_or_else(|| GitError::OperationFailed("Missing working tree".into()))?;
            Ok((index, root.join(file).to_string_lossy().into_owned()))
        }
    }).await.map_err(|e| e.to_string())?.map_err(String::from)
}

// Diff operations
#[derive(Debug, Serialize, Deserialize)]
pub struct FileDiff {
    pub old_path: String,
    pub new_path: String,
    pub diff_text: String,
    pub additions: usize,
    pub deletions: usize,
}

#[tauri::command]
pub async fn git_get_diff(
    repo_path: String, file_path: String, staged: bool,
) -> Result<FileDiff, String> {
    // Validate file path before any git operations
    validate_file_path(&file_path)?;

    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        let mut diff_opts = DiffOptions::new();
        diff_opts.pathspec(&file_path);

        let diff = if staged {
            // Diff between HEAD and index (staged changes)
            let tree = head_tree(&repo)?;
            repo.diff_tree_to_index(tree.as_ref(), None, Some(&mut diff_opts))
        } else {
            // Diff between index and working directory (unstaged changes)
            repo.diff_index_to_workdir(None, Some(&mut diff_opts))
        }
        .map_err(GitError::from)?;

        let stats = diff.stats().map_err(GitError::from)?;

        let mut diff_text = String::new();
        diff.print(git2::DiffFormat::Patch, |_delta, _hunk, line| {
            diff_text.push_str(std::str::from_utf8(line.content()).unwrap_or(""));
            true
        })
        .map_err(GitError::from)?;

        Ok(FileDiff {
            old_path: file_path.clone(),
            new_path: file_path,
            diff_text,
            additions: stats.insertions(),
            deletions: stats.deletions(),
        })
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

// Remote operations
#[tauri::command]
pub async fn git_push(repo_path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        let head = repo.head().map_err(GitError::from)?;
        let branch_name = head
            .shorthand()
            .ok_or_else(|| GitError::OperationFailed("Failed to get branch name".to_string()))?
            .to_string();

        let mut remote = repo.find_remote("origin").map_err(GitError::from)?;

        let refspec = format!("refs/heads/{}", branch_name);
        remote.push(&[&refspec], None).map_err(GitError::from)?;

        Ok(format!("Pushed to origin/{}", branch_name))
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

#[tauri::command]
pub async fn git_pull(repo_path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        let head = repo.head().map_err(GitError::from)?;
        if !head.is_branch() || repo.state() != git2::RepositoryState::Clean {
            return Err("Switch to a branch and finish any ongoing Git operation before pulling".into());
        }
        let branch = head.shorthand().ok_or("Invalid branch name")?;
        let mut remote = repo.find_remote("origin").map_err(GitError::from)?;

        let refspec = format!("refs/heads/{branch}:refs/remotes/origin/{branch}");
        remote.fetch(&[&refspec], None, None).map_err(GitError::from)?;

        // Then merge
        let fetch_head = repo.find_reference(&format!("refs/remotes/origin/{branch}")).map_err(GitError::from)?;
        let fetch_commit =
            repo.reference_to_annotated_commit(&fetch_head).map_err(GitError::from)?;

        let analysis = repo.merge_analysis(&[&fetch_commit]).map_err(GitError::from)?;

        if analysis.0.is_up_to_date() {
            Ok("Already up to date".to_string())
        } else if analysis.0.is_fast_forward() {
            let mut reference = repo.head().map_err(GitError::from)?;
            if reference.name() != head.name() || reference.target() != head.target() ||
                !repo.statuses(None).map_err(GitError::from)?.is_empty() {
                return Err("Working tree changed. Commit or stash changes before pulling.".into());
            }
            let target = repo.find_commit(fetch_commit.id()).map_err(GitError::from)?;
            repo.checkout_tree(target.as_object(), Some(git2::build::CheckoutBuilder::new().safe()))
                .map_err(GitError::from)?;
            reference
                .set_target(fetch_commit.id(), "Fast-forward merge")
                .map_err(GitError::from)?;
            super::invalidate_file_index();
            Ok("Fast-forwarded".to_string())
        } else {
            Err(GitError::OperationFailed("Merge required - not yet implemented".to_string())
                .into())
        }
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

#[tauri::command]
pub async fn git_fetch(repo_path: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        let mut remote = repo.find_remote("origin").map_err(GitError::from)?;

        remote.fetch(&[] as &[&str], None, None).map_err(GitError::from)?;

        Ok("Fetched from origin".to_string())
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

// Branch operations
#[derive(Debug, Serialize, Deserialize)]
pub struct GitBranch {
    pub name: String,
    pub is_head: bool,
    pub is_remote: bool,
}

#[tauri::command]
pub async fn git_list_branches(repo_path: String) -> Result<Vec<GitBranch>, String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        let mut branches = Vec::new();
        let current_branch = repo.head().ok().and_then(|h| h.shorthand().map(String::from));

        for branch in repo.branches(None).map_err(GitError::from)? {
            let (branch, branch_type) = branch.map_err(GitError::from)?;
            let name = branch
                .name()
                .map_err(GitError::from)?
                .ok_or_else(|| GitError::OperationFailed("Branch name is not UTF-8".to_string()))?;

            branches.push(GitBranch {
                name: name.to_string(),
                is_head: current_branch.as_ref().map(|c| c == name).unwrap_or(false),
                is_remote: branch_type == BranchType::Remote,
            });
        }

        Ok(branches)
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

#[tauri::command]
pub async fn git_create_branch(repo_path: String, branch_name: String) -> Result<(), String> {
    // Validate branch name before any git operations
    validate_branch_name(&branch_name)?;

    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        let head = repo.head().map_err(GitError::from)?;
        let head_commit = head.peel_to_commit().map_err(GitError::from)?;

        repo.branch(&branch_name, &head_commit, false).map_err(GitError::from)?;

        Ok(())
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

#[tauri::command]
pub async fn git_checkout_branch(repo_path: String, branch_name: String) -> Result<(), String> {
    // Validate branch name before any git operations
    validate_branch_name(&branch_name)?;

    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        let (object, reference) = repo.revparse_ext(&branch_name).map_err(GitError::from)?;

        repo.checkout_tree(&object, None).map_err(GitError::from)?;

        match reference {
            Some(gref) => {
                repo.set_head(gref.name().ok_or_else(|| {
                    GitError::OperationFailed("Invalid reference name".to_string())
                })?)
            }
            None => repo.set_head_detached(object.id()),
        }
        .map_err(GitError::from)?;

        super::invalidate_file_index();
        Ok(())
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

#[tauri::command]
pub async fn git_delete_branch(repo_path: String, branch_name: String) -> Result<(), String> {
    // Validate branch name before any git operations
    validate_branch_name(&branch_name)?;

    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        let mut branch =
            repo.find_branch(&branch_name, BranchType::Local).map_err(GitError::from)?;

        branch.delete().map_err(GitError::from)?;

        Ok(())
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

// Stash operations
#[tauri::command]
pub async fn git_stash_save(repo_path: String, message: Option<String>) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let mut repo = Repository::discover(path).map_err(GitError::from)?;

        // Get signature - fail if not configured (no silent fallback)
        let sig = get_signature(&repo)?;

        let stash_id = repo
            .stash_save(
                &sig,
                message.as_deref().unwrap_or("WIP on stash"),
                Some(git2::StashFlags::DEFAULT),
            )
            .map_err(GitError::from)?;

        Ok(stash_id.to_string())
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GitStash {
    pub index: usize,
    pub message: String,
    pub oid: String,
}

#[tauri::command]
pub async fn git_stash_list(repo_path: String) -> Result<Vec<GitStash>, String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let mut repo = Repository::discover(path).map_err(GitError::from)?;

        let mut stashes = Vec::new();
        repo.stash_foreach(|index, message, oid| {
            stashes.push(GitStash { index, message: message.to_string(), oid: oid.to_string() });
            true
        })
        .map_err(GitError::from)?;

        Ok(stashes)
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

#[tauri::command]
pub async fn git_stash_pop(repo_path: String, index: usize) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let mut repo = Repository::discover(path).map_err(GitError::from)?;

        repo.stash_pop(index, None).map_err(GitError::from)?;

        Ok(())
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

#[tauri::command]
pub async fn git_stash_drop(repo_path: String, index: usize) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let mut repo = Repository::discover(path).map_err(GitError::from)?;

        repo.stash_drop(index).map_err(GitError::from)?;

        Ok(())
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

// Commit history operations
#[derive(Debug, Serialize, Deserialize)]
pub struct GitCommit {
    pub id: String,
    pub author: String,
    pub email: String,
    pub message: String,
    pub timestamp: i64,
    pub parent_ids: Vec<String>,
}

#[tauri::command]
pub async fn git_log(repo_path: String, limit: Option<usize>) -> Result<Vec<GitCommit>, String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        let mut revwalk = repo.revwalk().map_err(GitError::from)?;
        revwalk.push_head().map_err(GitError::from)?;
        revwalk.set_sorting(git2::Sort::TIME).map_err(GitError::from)?;

        let mut commits = Vec::new();
        let limit = limit.unwrap_or(100);

        for (i, oid) in revwalk.enumerate() {
            if i >= limit {
                break;
            }

            let oid = oid.map_err(GitError::from)?;
            let commit = repo.find_commit(oid).map_err(GitError::from)?;

            let author = commit.author();
            let parent_ids: Vec<String> = commit.parent_ids().map(|id| id.to_string()).collect();

            commits.push(GitCommit {
                id: commit.id().to_string(),
                author: author.name().unwrap_or("Unknown").to_string(),
                email: author.email().unwrap_or("").to_string(),
                message: commit.message().unwrap_or("").to_string(),
                timestamp: commit.time().seconds(),
                parent_ids,
            });
        }

        Ok(commits)
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

// Discard changes
#[tauri::command]
pub async fn git_discard_file(repo_path: String, file_path: String) -> Result<(), String> {
    // Validate file path before any git operations
    validate_file_path(&file_path)?;

    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        if repo.index().map_err(GitError::from)?.get_path(Path::new(&file_path), 0).is_none() {
            return Err("Cannot restore a file without a staged version".into());
        }
        let mut checkout_builder = git2::build::CheckoutBuilder::new();
        if file_path.contains(['*', '?', '[', '\\']) || file_path.starts_with(['!', ':']) {
            return Err("Cannot safely restore a path containing Git pattern characters".into());
        }
        checkout_builder.path(&file_path);
        checkout_builder.force();

        repo.checkout_index(None, Some(&mut checkout_builder))
            .map_err(GitError::from)?;

        Ok(())
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

#[tauri::command]
pub async fn git_discard_all(repo_path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let path = Path::new(&repo_path);
        let repo = Repository::discover(path).map_err(GitError::from)?;

        let mut checkout_builder = git2::build::CheckoutBuilder::new();
        checkout_builder.force();
        checkout_builder.remove_untracked(true);

        repo.checkout_head(Some(&mut checkout_builder)).map_err(GitError::from)?;

        Ok(())
    })
    .await
    .map_err(|e| GitError::TaskFailed(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn pull_keeps_local_edits_and_fast_forwards_clean_checkout() {
        let origin = tempfile::tempdir().unwrap();
        let local = tempfile::tempdir().unwrap();
        let repo = Repository::init(origin.path()).unwrap();
        let sig = Signature::now("Test", "test@example.org").unwrap();
        let commit = |text: &str| {
            std::fs::write(origin.path().join("file.txt"), text).unwrap();
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("file.txt")).unwrap();
            index.write().unwrap();
            let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
            let parent = repo.head().ok().map(|h| h.peel_to_commit().unwrap());
            repo.commit(Some("HEAD"), &sig, &sig, text, &tree, &parent.iter().collect::<Vec<_>>()).unwrap()
        };
        let base = commit("base");
        let checkout = Repository::clone(origin.path().to_str().unwrap(), local.path()).unwrap();
        let next = commit("remote");
        let path = local.path().join("file.txt");
        let root = local.path().to_str().unwrap().to_owned();
        std::fs::write(&path, "local").unwrap();
        assert!(git_pull(root.clone()).await.is_err());
        assert_eq!(checkout.head().unwrap().target(), Some(base));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "local");
        std::fs::write(&path, "base").unwrap();
        git_pull(root).await.unwrap();
        assert_eq!(checkout.head().unwrap().target(), Some(next));
        assert_eq!(std::fs::read_to_string(path).unwrap(), "remote");
    }

    #[tokio::test]
    async fn partial_staging_preserves_index_on_discard() {
        let dir = tempfile::tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let root = dir.path().to_string_lossy().into_owned();
        let file = "example.txt".to_owned();
        let path = dir.path().join(&file);
        std::fs::write(&path, "base").unwrap();
        git_stage_file(root.clone(), file.clone()).await.unwrap();
        assert_eq!(git_diff_sources(root.clone(), file.clone(), true).await.unwrap(), ("".into(), "base".into()));
        git_unstage_file(root.clone(), file.clone()).await.unwrap();
        assert!(!git_status(root.clone()).await.unwrap().changes[0].staged);
        git_stage_file(root.clone(), file.clone()).await.unwrap();
        let sig = Signature::now("Test", "test@example.org").unwrap();
        let tree = repo.find_tree(repo.index().unwrap().write_tree().unwrap()).unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "base", &tree, &[]).unwrap();
        std::fs::write(&path, "staged").unwrap();
        git_stage_file(root.clone(), file.clone()).await.unwrap();
        std::fs::write(&path, "working").unwrap();
        let changes = git_status(root.clone()).await.unwrap().changes;
        assert_eq!(changes.len(), 2);
        assert!(changes[0].staged && !changes[1].staged);
        assert_eq!(git_diff_sources(root.clone(), file.clone(), true).await.unwrap(), ("base".into(), "staged".into()));
        assert_eq!(git_diff_sources(root.clone(), file.clone(), false).await.unwrap().0, "staged");
        git_discard_file(root.clone(), file.clone()).await.unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "staged");
        std::fs::remove_file(path).unwrap();
        git_stage_file(root.clone(), file.clone()).await.unwrap();
        assert_eq!(git_diff_sources(root, file, true).await.unwrap(), ("base".into(), "".into()));
    }

    #[test]
    fn test_validate_file_path_valid() {
        assert!(validate_file_path("src/main.rs").is_ok());
        assert!(validate_file_path("file.txt").is_ok());
        assert!(validate_file_path("foo/bar/baz.rs").is_ok());
    }

    #[test]
    fn test_validate_file_path_absolute() {
        assert!(validate_file_path("/etc/passwd").is_err());
        assert!(validate_file_path("/home/user/file.txt").is_err());
    }

    #[test]
    fn test_validate_file_path_traversal() {
        assert!(validate_file_path("../secret.txt").is_err());
        assert!(validate_file_path("foo/../../../etc/passwd").is_err());
        assert!(validate_file_path("foo/bar/../../baz").is_err());
    }

    #[test]
    fn test_validate_file_path_empty() {
        assert!(validate_file_path("").is_err());
    }

    #[test]
    fn test_validate_branch_name_valid() {
        assert!(validate_branch_name("main").is_ok());
        assert!(validate_branch_name("feature/new-thing").is_ok());
        assert!(validate_branch_name("release-1.0").is_ok());
    }

    #[test]
    fn test_validate_branch_name_invalid() {
        assert!(validate_branch_name("").is_err());
        assert!(validate_branch_name("-starts-with-dash").is_err());
        assert!(validate_branch_name("branch.lock").is_err());
        assert!(validate_branch_name("branch..name").is_err());
        assert!(validate_branch_name("branch name").is_err());
        assert!(validate_branch_name("branch~name").is_err());
    }
}
