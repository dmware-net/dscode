use dscode_extension_host::PathValidator;
use globset::{Glob, GlobSet, GlobSetBuilder};
use grep_matcher::Matcher;
use grep_searcher::{sinks::UTF8, BinaryDetection, SearcherBuilder};
use ignore::WalkBuilder;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Arc;
use tokio::sync::RwLock;

#[derive(Debug, Clone, Serialize)]
pub struct SearchResult {
    pub path: String,
    pub line: usize,
    pub column: usize,
    pub text: String,
    pub r#match: String,
    #[serde(skip)]
    offset: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    pub query: String,
    pub case_sensitive: bool,
    pub use_regex: bool,
    pub whole_word: bool,
    pub include_pattern: Option<String>,
    pub exclude_pattern: Option<String>,
    pub max_results: Option<usize>,
}

fn globs(patterns: Option<&str>) -> Result<GlobSet, String> {
    let mut builder = GlobSetBuilder::new();
    for pattern in patterns.unwrap_or_default().split(',').map(str::trim).filter(|s| !s.is_empty()) {
        builder.add(Glob::new(pattern).map_err(|e| e.to_string())?);
    }
    builder.build().map_err(|e| e.to_string())
}

fn perform_search(
    root_path: &str, options: &SearchOptions, validator: &PathValidator, limit: usize,
) -> Result<Vec<SearchResult>, String> {
    let root = validator.validate_file_path(root_path)?;
    if !root.is_dir() || options.query.is_empty() {
        return Err("Choose a workspace folder and enter a search term".into());
    }
    let mut pattern = if options.use_regex {
        options.query.clone()
    } else {
        regex::escape(&options.query)
    };
    if options.whole_word {
        pattern = format!(r"\b(?:{pattern})\b");
    }
    let line_matcher = grep_regex::RegexMatcherBuilder::new()
        .case_insensitive(!options.case_sensitive)
        .build(&pattern)
        .map_err(|e| e.to_string())?;
    let include = globs(options.include_pattern.as_deref())?;
    let exclude = globs(options.exclude_pattern.as_deref())?;
    let mut results = Vec::new();
    let mut bytes = 0;
    let mut searcher = SearcherBuilder::new()
        .binary_detection(BinaryDetection::quit(0))
        .bom_sniffing(false)
        .build();
    let walker = WalkBuilder::new(&root)
        .hidden(false)
        .require_git(false)
        .filter_entry(|entry| {
            entry.depth() == 0 || !matches!(entry.file_name().to_str(), Some(".git" | "node_modules" | "target"))
        })
        .build();
    for entry in walker.flatten() {
        if results.len() >= limit {
            break;
        }
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        let path = entry.path();
        let Ok(relative) = path.strip_prefix(&root) else { continue };
        if (!include.is_empty() && !include.is_match(relative)) || exclude.is_match(relative) {
            continue;
        }
        let relative = relative.to_string_lossy();
        let _ = searcher.search_path(&line_matcher, path, UTF8(|lnum, line| {
            let text = line.trim_end_matches(['\r', '\n']);
            let mut last = 0;
            let mut column = 1;
            let _ = line_matcher.find_iter(text.as_bytes(), |found| {
                if !text.is_char_boundary(found.start()) || !text.is_char_boundary(found.end()) {
                    return true;
                }
                bytes += text.len();
                if bytes > 16 * 1024 * 1024 {
                    return false;
                }
                column += text[last..found.start()].encode_utf16().count();
                last = found.start();
                results.push(SearchResult {
                    path: relative.to_string(),
                    line: lnum as usize,
                    column,
                    text: text.to_owned(),
                    r#match: text[found.start()..found.end()].to_owned(),
                    offset: found.start(),
                });
                results.len() < limit
            });
            Ok(results.len() < limit && bytes <= 16 * 1024 * 1024)
        }));
        if bytes > 16 * 1024 * 1024 {
            return Err("Search results exceed 16 MiB. Narrow the search.".into());
        }
    }
    Ok(results)
}

#[tauri::command]
pub async fn search_in_files(
    root_path: String, options: SearchOptions,
    path_validator: tauri::State<'_, Arc<RwLock<PathValidator>>>,
) -> Result<Vec<SearchResult>, String> {
    let validator = path_validator.read().await.clone();
    tokio::task::spawn_blocking(move || {
        let limit = options.max_results.unwrap_or(1000).min(10000);
        perform_search(&root_path, &options, &validator, limit)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn replace_matches(content: &str, matches: &[SearchResult], replacement: &str) -> Result<String, String> {
    let mut lines = content.split_inclusive('\n');
    let mut line_number = 0;
    let mut line = "";
    let mut start = 0;
    let mut cursor = 0;
    let mut output = String::with_capacity(content.len());
    for hit in matches {
        while line_number < hit.line {
            start += line.len();
            line = lines.next().ok_or("File changed during search")?;
            line_number += 1;
        }
        if line.trim_end_matches(['\r', '\n']) != hit.text {
            return Err(format!("{} changed during search", hit.path));
        }
        let offset = start + hit.offset;
        output.push_str(content.get(cursor..offset).ok_or("Invalid match range")?);
        output.push_str(replacement);
        cursor = offset + hit.r#match.len();
    }
    output.push_str(content.get(cursor..).ok_or("Invalid match range")?);
    Ok(output)
}

#[tauri::command]
pub async fn replace_in_files(
    root_path: String, replace_text: String, options: SearchOptions,
    path_validator: tauri::State<'_, Arc<RwLock<PathValidator>>>,
) -> Result<usize, String> {
    let validator = path_validator.read().await.clone();
    tokio::task::spawn_blocking(move || {
        let root = validator.validate_file_path(&root_path)?;
        let limit = options.max_results.unwrap_or(1000).min(10000);
        let hits = perform_search(&root_path, &options, &validator, limit + 1)?;
        if hits.len() > limit {
            return Err(format!("More than {limit} matches. Narrow the search before replacing."));
        }
        let mut files = BTreeMap::<String, Vec<SearchResult>>::new();
        for hit in hits {
            files.entry(hit.path.clone()).or_default().push(hit);
        }
        let mut modified = 0;
        for (relative, matches) in files {
            let path = validator.validate_file_path(&root.join(&relative).to_string_lossy())?;
            let content = std::fs::read_to_string(&path).map_err(|e| format!("{relative}: {e}"))?;
            let updated = replace_matches(&content, &matches, &replace_text)?;
            if updated != content {
                std::fs::write(path, updated).map_err(|e| format!("{relative}: {e}"))?;
                modified += 1;
            }
        }
        Ok(modified)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_and_replace_preserve_unicode_and_only_replace_original_matches() {
        let dir = tempfile::tempdir().unwrap();
        let mut validator = PathValidator::new();
        validator.add_workspace_folder(dir.path().to_owned());
        let content = "😀 cat cat scatter\r\nCat\r\n";
        for path in ["test.ts", "skip.ts", "other.js"] {
            std::fs::write(dir.path().join(path), content).unwrap();
        }
        let options = SearchOptions {
            query: "cat|dog".into(),
            case_sensitive: false,
            whole_word: true,
            use_regex: true,
            include_pattern: Some("*.ts".into()),
            exclude_pattern: Some("skip.ts".into()),
            max_results: None,
        };
        let root = dir.path().to_str().unwrap();
        let hits = perform_search(root, &options, &validator, 10).unwrap();
        assert_eq!(hits.len(), 3);
        assert_eq!(hits[0].column, 4);
        assert_eq!(hits[1].column, 8);
        assert_eq!(hits[0].path, "test.ts");
        assert_eq!(replace_matches(content, &hits, "cat!").unwrap(), "😀 cat! cat! scatter\r\ncat!\r\n");
        assert!(replace_matches("changed", &hits, "x").is_err());
        assert_eq!(perform_search(root, &options, &validator, 1).unwrap().len(), 1);
    }
}
