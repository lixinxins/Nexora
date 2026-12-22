use crate::*;
use calamine::{Reader, open_workbook_auto};
use rusqlite::{OptionalExtension, params};
use std::io::{Read, Seek, SeekFrom};

fn parse(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let raw: String = row.get(0)?;
    serde_json::from_str(&raw).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })
}

pub fn dispatch(state: &Backend, i: &Value) -> Result<Value> {
    let op = required(i, "op")?;
    if op == "export" {
        let Some(root) = rfd::FileDialog::new()
            .set_title("选择文档导出目录")
            .pick_folder()
        else {
            return Ok(Value::Null);
        };
        let mut saved = 0;
        let mut errors = vec![];
        for item in array(i, "ids") {
            let id = item.as_str().context("无效文档")?;
            let result = (|| -> Result<()> {
                let (meta, body) = lock(&state.db)?.query_row(
                    "SELECT meta,body FROM nx_documents WHERE id=?1",
                    [id],
                    |r| Ok((parse(r)?, r.get::<_, String>(1)?)),
                )?;
                let kind = text(&meta, "kind");
                let mut name = required(&meta, "title")?.replace(['/', ':', '\\', '\0'], "_");
                let ext = if !text(&meta, "ext").is_empty() {
                    text(&meta, "ext")
                } else {
                    std::path::Path::new(text(&meta, "fileName"))
                        .extension()
                        .and_then(|e| e.to_str())
                        .unwrap_or("md")
                };
                ensure!(
                    ext.chars().all(|c| c.is_ascii_alphanumeric()),
                    "扩展名不合法"
                );
                if !name
                    .to_lowercase()
                    .ends_with(&format!(".{}", ext.to_lowercase()))
                {
                    name.push('.');
                    name.push_str(ext)
                }
                let path = root.join(
                    std::path::Path::new(&name)
                        .file_name()
                        .context("名称无效")?,
                );
                let mut tmp = tempfile::NamedTempFile::new_in(&root)?;
                if matches!(kind, "" | "markdown" | "code") {
                    let data: Value = serde_json::from_str(&body)?;
                    std::io::Write::write_all(
                        &mut tmp,
                        data["content"].as_str().context("缺少正文")?.as_bytes(),
                    )?;
                } else {
                    let src = authorized(state, required(&meta, "fileToken")?)?;
                    std::io::copy(&mut std::fs::File::open(src)?, &mut tmp)?;
                }
                tmp.persist_noclobber(&path)
                    .with_context(|| format!("{} 已存在或不可写", name))?;
                Ok(())
            })();
            match result {
                Ok(()) => saved += 1,
                Err(e) => errors.push(e.to_string()),
            }
        }
        return Ok(json!({"saved":saved,"errors":errors}));
    }
    if op == "unlink" {
        lock(&state.db)?.execute(
            "DELETE FROM nx_document_roots WHERE token=?1",
            [required(i, "rootToken")?],
        )?;
        return Ok(Value::Null);
    }
    if op == "folder" {
        let root = if let Some(token) = i["rootToken"].as_str() {
            let path: String = lock(&state.db)?.query_row(
                "SELECT path FROM nx_document_roots WHERE token=?1",
                [token],
                |r| r.get(0),
            )?;
            let p = std::path::PathBuf::from(path);
            ensure!(p.is_dir() && p.canonicalize()? == p, "关联目录不可用");
            p
        } else {
            let Some(root) = rfd::FileDialog::new()
                .set_title("关联本地目录并导入支持的文档")
                .pick_folder()
            else {
                return Ok(Value::Null);
            };
            root.canonicalize()?
        };
        let path = root.to_str().context("路径格式错误")?;
        let token: String = {
            let db = lock(&state.db)?;
            db.execute(
                "INSERT OR IGNORE INTO nx_document_roots VALUES(?1,?2)",
                params![uuid::Uuid::new_v4().to_string(), path],
            )?;
            db.query_row(
                "SELECT token FROM nx_document_roots WHERE path=?1",
                [path],
                |r| r.get(0),
            )?
        };
        let mut todo = vec![root.clone()];
        let mut files = vec![];
        let mut skipped = 0;
        while let Some(dir) = todo.pop() {
            let Ok(entries) = dir.read_dir() else {
                skipped += 1;
                continue;
            };
            for e in entries.flatten() {
                let p = e.path();
                if e.file_name().to_string_lossy().starts_with('.') || p.is_symlink() {
                    continue;
                }
                if p.is_dir() {
                    todo.push(p);
                    continue;
                }
                if !p.is_file() || files::format(&p).is_err() {
                    continue;
                }
                if files.len() >= 4000 {
                    skipped += 1;
                    continue;
                }
                files.push(json!({"filePath":p,"version":files::version(&p).ok(),"relative":p.strip_prefix(&root)?,"assetId":files::remember(state,&p)?}));
            }
        }
        return Ok(
            json!({"rootToken":token,"name":root.file_name().map(|v|v.to_string_lossy()),"files":files,"skipped":skipped}),
        );
    }
    if matches!(op, "open" | "page" | "sheet" | "version") {
        let p = if op != "open" && !text(i, "fileToken").is_empty() {
            let p = authorized(state, text(i, "fileToken"))?;
            ensure!(
                p == std::path::PathBuf::from(required(i, "filePath")?).canonicalize()?,
                "文档路径不匹配"
            );
            p
        } else {
            files::selected(state, i)?
        };
        if op == "open" {
            return files::open(state, &p);
        }
        if op == "version" {
            return Ok(json!(files::version(&p)?));
        }
        let kind = files::format(&p)?.0;
        if op == "page" {
            ensure!(matches!(kind, "markdown" | "code"), "不是文本文件");
            let pos = i["offset"].as_u64().unwrap_or_default();
            let mut file = std::fs::File::open(&p)?;
            file.seek(SeekFrom::Start(pos))?;
            let mut bytes = vec![];
            file.take(128 * 1024).read_to_end(&mut bytes)?;
            if let Err(e) = std::str::from_utf8(&bytes) {
                ensure!(e.error_len().is_none(), "仅支持 UTF-8 文件");
                bytes.truncate(e.valid_up_to());
            }
            return Ok(json!({"next":pos+bytes.len() as u64,"content":String::from_utf8(bytes)?}));
        }
        ensure!(kind == "sheet", "不是表格文件");
        let mut book = open_workbook_auto(&p)?;
        let names = book.sheet_names().to_vec();
        let index = i["sheet"].as_u64().unwrap_or_default() as usize;
        let range = book.worksheet_range(names.get(index).context("工作表不存在")?)?;
        let rows = range
            .rows()
            .take(20000)
            .map(|r| {
                r.iter()
                    .take(150)
                    .map(ToString::to_string)
                    .collect::<Vec<_>>()
            })
            .collect::<Vec<_>>();
        return Ok(
            json!({"names":names,"rows":rows,"height":range.height(),"width":range.width()}),
        );
    }
    let mut db = lock(&state.db)?;
    match op {
        "list" => {
            let mut stmt = db.prepare("SELECT meta FROM nx_documents")?;
            let docs = stmt
                .query_map([], parse)?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut options = json!({});
            for r in db
                .prepare("SELECT value,id FROM nx_library_settings")?
                .query_map([], |r| Ok((r.get::<_, String>(1)?, parse(r)?)))?
            {
                let (k, v) = r?;
                options[k] = v;
            }
            Ok(json!({"docs":docs,"options":options}))
        }
        "metadata" => {
            let tx = db.transaction()?;
            {
                let mut update = tx.prepare("UPDATE nx_documents SET meta=?2 WHERE id=?1")?;
                for meta in array(i, "items") {
                    let id = required(meta, "id")?;
                    ensure!(
                        update.execute(params![id, meta.to_string()])? == 1,
                        "找不到文档，已取消本次批量操作"
                    );
                }
            }
            tx.commit()?;
            Ok(Value::Null)
        }
        "setting" => {
            db.execute(
                "INSERT OR REPLACE INTO nx_library_settings VALUES (?1,?2)",
                params![required(i, "key")?, i["value"].to_string()],
            )?;
            Ok(Value::Null)
        }
        "read" => Ok(db.query_row(
            "SELECT body FROM nx_documents WHERE id=?1",
            [required(i, "id")?],
            parse,
        )?),
        "search" => {
            let q = required(i, "query")?;
            let (sql, pattern) = if q.chars().count() >= 3 {
                (
                    "SELECT id,content FROM nx_document_fts WHERE nx_document_fts MATCH ?1",
                    format!("\"{}\"", q.replace('"', "\"\"")),
                )
            } else {
                (
                    "SELECT id,content FROM nx_document_fts WHERE instr(lower(content),lower(?1))>0",
                    q.to_owned(),
                )
            };
            let mut stmt = db.prepare(sql)?;
            let mut results = json!({});
            for row in stmt.query_map([pattern], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })? {
                let (id, content) = row?;
                let needle = q.to_lowercase();
                if let Some((n, line)) = content
                    .lines()
                    .enumerate()
                    .find(|(_, s)| s.to_lowercase().contains(&needle))
                {
                    let start = line.to_lowercase().find(&needle).unwrap_or_default();
                    let skip = line
                        .char_indices()
                        .take_while(|(p, _)| *p < start)
                        .count()
                        .saturating_sub(30);
                    results[id] = json!({"line":n+1,"text":line.chars().skip(skip).take(140).collect::<String>()});
                }
            }
            Ok(results)
        }
        "write" | "import" | "remove" => {
            let tx = db.transaction()?;
            let id = required(i, "id")?;
            if op == "remove" {
                tx.execute("DELETE FROM nx_document_files WHERE token=(SELECT json_extract(meta,'$.fileToken') FROM nx_documents WHERE id=?1) AND NOT EXISTS(SELECT 1 FROM nx_documents WHERE id<>?1 AND json_extract(meta,'$.fileToken')=token)",[id])?;
                tx.execute("DELETE FROM nx_documents WHERE id=?1", [id])?;
                tx.execute("DELETE FROM nx_document_fts WHERE rowid IN (SELECT rowid FROM nx_document_fts WHERE id=?1)",[id])?;
            } else {
                ensure!(i["meta"]["id"] == id, "文档标识不一致");
                if op == "import"
                    && tx
                        .query_row("SELECT 1 FROM nx_documents WHERE id=?1", [id], |r| {
                            r.get::<_, i64>(0)
                        })
                        .optional()?
                        .is_some()
                {
                    return Ok(Value::Null);
                }
                tx.execute("INSERT INTO nx_documents(id,meta) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET meta=excluded.meta",params![id,i["meta"].to_string()])?;
                if i["body"].is_object() {
                    tx.execute(
                        "UPDATE nx_documents SET body=?2 WHERE id=?1",
                        params![id, i["body"].to_string()],
                    )?;
                    let key: i64 =
                        tx.query_row("SELECT rowid FROM nx_documents WHERE id=?1", [id], |r| {
                            r.get(0)
                        })?;
                    tx.execute(
                        "INSERT OR REPLACE INTO nx_document_fts(rowid,id,content) VALUES(?1,?2,?3)",
                        params![key, id, text(&i["body"], "content")],
                    )?;
                }
            }
            tx.commit()?;
            Ok(Value::Null)
        }
        _ => bail!("未知文档库操作"),
    }
}

// Only paths returned by a native file picker can acquire a persistent read token.
// Metadata edits and migrations cannot grant access to a new disk path.
pub fn grant(state: &Backend, p: &std::path::Path) -> Result<String> {
    let path = p
        .canonicalize()?
        .to_str()
        .context("文件路径编码不支持")?
        .to_owned();
    let db = lock(&state.db)?;
    db.execute(
        "INSERT OR IGNORE INTO nx_document_files(token,path) VALUES(?1,?2)",
        params![uuid::Uuid::new_v4().to_string(), path],
    )?;
    Ok(db.query_row(
        "SELECT token FROM nx_document_files WHERE path=?1",
        [path],
        |r| r.get(0),
    )?)
}
fn authorized(state: &Backend, token: &str) -> Result<std::path::PathBuf> {
    let path: String = lock(&state.db)?
        .query_row(
            "SELECT path FROM nx_document_files WHERE token=?1",
            [token],
            |r| r.get(0),
        )
        .context("请重新打开文件")?;
    let p = std::path::PathBuf::from(path);
    ensure!(p.canonicalize()? == p && p.is_file(), "文件位置已变化");
    Ok(p)
}
pub fn resource(
    state: &Backend,
    req: tauri::http::Request<Vec<u8>>,
) -> Result<tauri::http::Response<Vec<u8>>> {
    use tauri::http::{Response, header};
    let token = req.uri().path().trim_start_matches('/');
    let path = authorized(state, token)?;
    let (kind, mime) = files::format(&path)?;
    ensure!(
        matches!(kind, "image" | "audio" | "video" | "pdf" | "docx"),
        "不支持预览"
    );
    let mut file = std::fs::File::open(&path)?;
    let size = file.metadata()?.len();
    ensure!(size > 0, "文件为空");
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        )
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Length, Content-Range, Accept-Ranges",
        )
        .header(header::ACCEPT_RANGES, "bytes");
    let mut count = size;
    if let Some((s, e)) = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("bytes="))
        .and_then(|v| v.split_once('-'))
    {
        let start = if s.is_empty() {
            size.saturating_sub(e.parse()?)
        } else {
            s.parse()?
        };
        let mut end = if e.is_empty() || s.is_empty() {
            size - 1
        } else {
            e.parse::<u64>()?.min(size - 1)
        };
        if start > end {
            return Ok(response
                .status(416)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .body(vec![])?);
        }
        if matches!(kind, "audio" | "video") {
            end = end.min(start + 2 * 1024 * 1024 - 1)
        }
        file.seek(SeekFrom::Start(start))?;
        count = end - start + 1;
        response = response
            .status(206)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
    }
    let mut bytes = vec![];
    if req.method() != tauri::http::Method::HEAD {
        ensure!(count <= 100 * 1024 * 1024, "文件过大，请使用分段读取");
        file.take(count).read_to_end(&mut bytes)?;
    }
    Ok(response.header(header::CONTENT_LENGTH, count).body(bytes)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn document_library_lifecycle() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = Backend::new(store::open(dir.path())?);
        let call = |input: Value| dispatch(&state, &input);
        let item = json!({"op":"import","id":"1","meta":{"id":"1","title":"工作记录"},"body":{"content":"a\n数据库部署","revisions":[{"content":"原文"}]}});
        call(item.clone())?;
        let list = call(json!({"op":"list"}))?;
        assert!(
            call(json!({"op":"metadata","items":[{"id":"1","title":"改名"},{"id":"missing"}]}))
                .is_err()
        );
        assert_eq!(call(json!({"op":"list"}))?["docs"][0]["title"], "工作记录");
        call(json!({"op":"metadata","items":[{"id":"1","title":"改名"}]}))?;
        assert_eq!(call(json!({"op":"list"}))?["docs"][0]["title"], "改名");
        assert!(list["docs"][0].get("content").is_none());
        for q in ["数据库", "部署"] {
            assert_eq!(call(json!({"op":"search","query":q}))?["1"]["line"], 2);
        }
        call(json!({"op":"write","id":"1","meta":{"id":"1","trashedAt":1}}))?;
        call(item)?;
        assert_eq!(call(json!({"op":"list"}))?["docs"][0]["trashedAt"], 1);
        assert_eq!(
            call(json!({"op":"read","id":"1"}))?["revisions"][0]["content"],
            "原文"
        );
        call(json!({"op":"write","id":"1","meta":{"id":"1"},"body":{"content":"已更新"}}))?;
        assert_eq!(call(json!({"op":"search","query":"部署"}))?, json!({}));
        call(json!({"op":"remove","id":"1"}))?;
        assert_eq!(call(json!({"op":"search","query":"已更新"}))?, json!({}));
        Ok(())
    }
    #[test]
    fn document_library_file_boundary() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let state = Backend::new(store::open(dir.path())?);
        let path = dir.path().join("demo.log");
        let data = "数".repeat(50000);
        std::fs::write(&path, &data)?;
        assert!(dispatch(&state, &json!({"op":"page","filePath":path})).is_err());
        let token = grant(&state, &path)?;
        let read = |offset: u64| {
            dispatch(
                &state,
                &json!({"op":"page","filePath":path,"fileToken":token,"offset":offset}),
            )
        };
        let a = read(0)?;
        let b = read(a["next"].as_u64().unwrap())?;
        assert_eq!(
            format!("{}{}", text(&a, "content"), text(&b, "content")),
            data
        );
        let media = dir.path().join("demo.mp4");
        std::fs::write(&media, b"0123456789")?;
        let token = grant(&state, &media)?;
        let response = resource(
            &state,
            tauri::http::Request::builder()
                .uri(format!("/{token}"))
                .header("range", "bytes=2-5")
                .body(vec![])?,
        )?;
        assert_eq!(response.status(), 206);
        assert_eq!(response.body(), b"2345");
        Ok(())
    }
}
