use std::fs;
use std::path::{Path, PathBuf};

// Case 213 (owner 09.12.2026, «добавил папку — оно раскидало по слотам»): the documents of a folder
// the seafarer chose. Only names are read here — PDF files and photos, the folder and what lies up to
// FOLDER_DEPTH levels below it; hidden entries and links are passed by. The list comes sorted and cut to
// `limit`, with the full count beside it, so that the page can say how many were left for the next time.
const FOLDER_DOCUMENT_EXTENSIONS: [&str; 5] = ["pdf", "jpg", "jpeg", "png", "webp"];
const FOLDER_DEPTH: usize = 3;
const FOLDER_SCAN_MAX: usize = 5000;

fn folder_documents(root: &Path, limit: usize) -> Result<(Vec<String>, usize), String> {
    if !root.is_dir() {
        return Err("Not a folder".into());
    }
    let mut found: Vec<PathBuf> = Vec::new();
    let mut queue: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    let mut seen = 0usize;
    while let Some((dir, depth)) = queue.pop() {
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) if depth == 0 => return Err(e.to_string()),
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            seen += 1;
            if seen > FOLDER_SCAN_MAX {
                break;
            }
            let path = entry.path();
            let hidden = entry.file_name().to_string_lossy().starts_with('.');
            let Ok(kind) = entry.file_type() else { continue };
            if hidden || kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                if depth < FOLDER_DEPTH {
                    queue.push((path, depth + 1));
                }
            } else if kind.is_file()
                && path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| FOLDER_DOCUMENT_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
            {
                found.push(path);
            }
        }
    }
    found.sort();
    let total = found.len();
    Ok((
        found.into_iter().take(limit).map(|p| p.to_string_lossy().to_string()).collect(),
        total,
    ))
}

#[tauri::command]
pub fn list_folder_documents(path: String, limit: Option<usize>) -> Result<serde_json::Value, String> {
    let (files, total) = folder_documents(Path::new(&path), limit.unwrap_or(20).clamp(1, 100))?;
    Ok(serde_json::json!({ "files": files, "total": total }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_gives_its_documents_sorted_counted_and_cut_to_the_limit() {
        let root = std::env::temp_dir().join(format!("skipi-folder-213-{}", uuid::Uuid::new_v4()));
        let deep = root.join("a").join("b").join("c").join("d");
        fs::create_dir_all(&deep).unwrap();
        fs::create_dir_all(root.join(".hidden")).unwrap();
        for name in ["b.PDF", "a.jpg", "notes.txt", ".secret.pdf", "a/c.png", "a/b/c/x.webp", "a/b/c/d/too-deep.pdf", ".hidden/h.pdf"] {
            fs::write(root.join(name), b"x").unwrap();
        }
        let names = |list: &[String]| -> Vec<String> {
            list.iter().map(|p| p[root.to_string_lossy().len() + 1..].replace('\\', "/")).collect()
        };
        let (all, total) = folder_documents(&root, 20).unwrap();
        // sorted as paths: what lies in a sub-folder comes before the files beside that sub-folder
        assert_eq!(names(&all), ["a/b/c/x.webp", "a/c.png", "a.jpg", "b.PDF"]);
        assert_eq!(total, 4);
        let (cut, total) = folder_documents(&root, 2).unwrap();
        assert_eq!((names(&cut), total), (vec!["a/b/c/x.webp".to_string(), "a/c.png".to_string()], 4));
        assert!(folder_documents(&root.join("a.jpg"), 20).is_err(), "a file is not a folder");
        fs::remove_dir_all(root).unwrap();
    }
}
