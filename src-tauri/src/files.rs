use crate::*;
use base64::Engine;
use rfd::FileDialog;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    time::UNIX_EPOCH,
};

pub fn cancel() -> Value {
    json!({"success":false,"canceled":true,"message":"已取消"})
}
pub fn launch(path: &Path, reveal: bool) -> Result<()> {
    let path = path.canonicalize()?;
    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");
    #[cfg(target_os = "macos")]
    if reveal {
        command.arg("-R");
    }
    #[cfg(target_os = "windows")]
    let mut command = Command::new("explorer.exe");
    #[cfg(target_os = "windows")]
    if reveal {
        command.arg("/select,");
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut command = Command::new("xdg-open");
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let path = if reveal {
        path.parent().context("未找到目录")?.to_owned()
    } else {
        path
    };
    #[cfg(target_os = "macos")]
    ensure!(
        command.arg(path).status()?.success(),
        "系统无法打开该项目，请检查文件位置和默认打开方式"
    );
    #[cfg(not(target_os = "macos"))]
    command.arg(path).spawn()?;
    Ok(())
}
pub fn version(p: &Path) -> Result<String> {
    let meta = p.metadata()?;
    Ok(format!(
        "{}-{}",
        meta.len(),
        meta.modified()?.duration_since(UNIX_EPOCH)?.as_nanos()
    ))
}
pub fn remember(state: &Backend, path: &Path) -> Result<String> {
    let path = path.canonicalize()?;
    let mut assets = lock(&state.assets)?;
    let key = assets
        .iter()
        .position(|(_, p)| *p == path)
        .and_then(|i| assets.remove(i))
        .map(|v| v.0)
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    // 仅保留本次会话最近授权的路径，过期后需重新选择文件。
    if assets.len() >= 4096 {
        assets.pop_front();
    }
    assets.push_back((key.clone(), path));
    Ok(key)
}
pub fn selected(state: &Backend, i: &Value) -> Result<PathBuf> {
    let path = PathBuf::from(required(i, "filePath")?).canonicalize()?;
    ensure!(
        lock(&state.assets)?.iter().any(|(_, p)| *p == path),
        "请重新选择文件"
    );
    Ok(path)
}
pub fn save(
    state: &Backend,
    name: &str,
    content: &[u8],
    existing: Option<PathBuf>,
) -> Result<Value> {
    let name = Path::new(name)
        .file_name()
        .context("无效文件名")?
        .to_string_lossy();
    let path = match existing.or_else(|| {
        dialog(state, "docDir")
            .set_file_name(name.to_string())
            .save_file()
    }) {
        Some(path) => path,
        None => return Ok(cancel()),
    };
    let mut file = tempfile::NamedTempFile::new_in(path.parent().context("目录不存在")?)?;
    file.write_all(content)?;
    file.as_file().sync_all()?;
    file.persist(&path)?;
    remember(state, &path)?;
    Ok(json!({"success":true,"message":"文件已保存","filePath":path,"fileVersion":version(&path)?}))
}
pub fn format(p: &Path) -> Result<(&'static str, &'static str)> {
    Ok(
        match p
            .extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase()
            .as_str()
        {
            "md" | "markdown" | "mdown" | "txt" => ("markdown", "text/plain"),
            "sql"|"json"|"xml"|"yml"|"yaml"|"ini"|"conf"|"properties"|"toml"|"log"|"csv"|"tsv"|"html"|"js"|"ts"|"java"|"py"|"sh"|"rs"|"css" => ("code","text/plain"),
            "xlsx"|"xls"|"ods" => ("sheet","application/octet-stream"),
            "png" => ("image", "image/png"),
            "jpg" | "jpeg" => ("image", "image/jpeg"),
            "webp" => ("image", "image/webp"),
            "gif" => ("image", "image/gif"),
            "svg" => ("image", "image/svg+xml"),
            "bmp" => ("image", "image/bmp"),
            "avif" => ("image", "image/avif"),
            "mp4" | "m4v" => ("video", "video/mp4"),
            "mov" => ("video", "video/quicktime"),
            "webm" => ("video", "video/webm"),
            "mp3" => ("audio", "audio/mpeg"),
            "wav" => ("audio", "audio/wav"),
            "ogg" => ("audio", "audio/ogg"),
            "m4a" => ("audio", "audio/mp4"),
            "aac" => ("audio", "audio/aac"),
            "flac" => ("audio", "audio/flac"),
            "ogv" => ("video", "video/ogg"),
            "pdf" => ("pdf", "application/pdf"),
            "docx" => (
                "docx",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ),
            _ => bail!("暂不支持该文件类型"),
        },
    )
}
fn url(path: &Path) -> Result<String> {
    let (_, mime) = format(path)?;
    ensure!(
        path.metadata()?.len() <= 100 * 1024 * 1024,
        "预览文件大于 100 MB"
    );
    Ok(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(fs::read(path)?)
    ))
}
pub fn open(state: &Backend, p: &Path) -> Result<Value> {
    let (kind, _) = format(p)?;
    let name = p.file_name().context("无法读取文件名")?.to_string_lossy();
    let size = p.metadata()?.len();
    let kind = if matches!(kind,"markdown"|"code") && size > 4*1024*1024 { "large" } else { kind };
    ensure!(
        kind=="large" || size <= if kind == "markdown" {
            20 * 1024 * 1024
        } else {
            100 * 1024 * 1024
        },
        "文件过大"
    );
    let content = if matches!(kind,"markdown"|"code") {
        fs::read_to_string(p)?
            .trim_start_matches('\u{feff}')
            .to_owned()
    } else {
        String::new()
    };
    Ok(
        json!({"title":if kind=="markdown"{p.file_stem().unwrap_or_default().to_string_lossy()}else{name.clone()},
      "content":content,"kind":kind,"fileName":name,"fileSize":size,"filePath":p,"fileVersion":version(p)?,"assetId":remember(state,p)?,"fileToken":library::grant(state,p)?}),
    )
}

pub fn dispatch(state: &Backend, cmd: &str, i: &Value) -> Result<Value> {
    match cmd {
        "connections_select_sqlite_file" | "connections_select_security_file" => {
            Ok(json!(FileDialog::new().pick_file()))
        }
        "export_chunk" => export_chunk(state, i),
        "save_text_file" => save(
            state,
            required(i, "defaultFileName")?,
            i["content"].as_str().context("缺少文件内容")?.as_bytes(),
            None,
        ),
        "open_path" | "show_item_in_folder" => {
            let path = Path::new(required(i, "path")?)
                .canonicalize()
                .context("找不到文件，请检查文件是否已移动或删除")?;
            if cmd=="open_path" && matches!(format(&path),Ok(("code",_))) {
                ensure!(!matches!(path.extension().and_then(|v|v.to_str()).unwrap_or_default().to_ascii_lowercase().as_str(),"sh"|"py"|"js"|"ts"|"java"|"rs"),"请在文档编辑器中查看脚本");
            }
            if cmd == "open_path" && format(&path).is_err() {
                let extension = path
                    .extension()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_ascii_lowercase();
                ensure!(
                    matches!(
                        extension.as_str(),
                        "tsv" | "csv" | "xlsx" | "xml" | "json" | "sql" | "html" | "doc"
                    ) && lock(&state.assets)?.iter().any(|(_, p)| p == &path),
                    "请从文件夹中打开该文件"
                );
            }
            launch(&path, cmd == "show_item_in_folder")?;
            Ok(ok())
        }
        "documents_open" => {
            let Some(paths) = dialog(state, "docDir").pick_files() else {
                return Ok(cancel());
            };
            let (mut files, mut errors) = (vec![], vec![]);
            for p in paths {
                match open(state, &p) {
                    Ok(file) => files.push(file),
                    Err(e) => errors.push(format!("{}：{e}", p.display())),
                }
            }
            Ok(json!({"success":true,"files":files,"errors":errors}))
        }
        "documents_preview" => {
            let path = lock(&state.assets)?
                .iter()
                .find(|(id, _)| id == text(i, "assetId"))
                .map(|(_, p)| p.clone())
                .context("请重新打开文件")?;
            Ok(json!({"success":true,"url":url(&path)?,"kind":format(&path)?.0}))
        }
        "markdown_read_image" => {
            let path = selected(state, i)?;
            let dir = path.parent().context("文档目录无效")?;
            let asset = dir.join(required(i, "source")?).canonicalize()?;
            ensure!(
                asset.starts_with(dir) && format(&asset)?.0 == "image",
                "只允许读取当前文档目录中的图片"
            );
            Ok(json!(url(&asset)?))
        }
        "markdown_save" => {
            let existing = if !text(i, "filePath").is_empty() && i["saveAs"] != true {
                let p = match selected(state, i) {
                    Ok(p) => p,
                    Err(e) if i["automatic"] == true => {
                        return Err(e.context("请手动保存并重新选择原文件"));
                    }
                    Err(_) => {
                        let original = PathBuf::from(required(i, "filePath")?);
                        let Some(path) = FileDialog::new()
                            .set_title("重新关联原文档，确认后将保存当前草稿")
                            .set_directory(original.parent().context("文档路径无效")?)
                            .pick_file()
                        else {
                            return Ok(cancel());
                        };
                        ensure!(
                            path.canonicalize()? == original.canonicalize()?,
                            "请选择原文件，保存到其他位置请使用另存为"
                        );
                        remember(state, &path)?;
                        path
                    }
                };
                ensure!(
                    matches!(format(&p)?.0,"markdown"|"code") && version(&p)? == text(i, "fileVersion"),
                    "源文件已变化，请另存为"
                );
                Some(p)
            } else {
                None
            };
            save(
                state,
                &if i["code"]==true {required(i,"title")?.to_string()} else {format!("{}.md", required(i, "title")?)},
                i["content"].as_str().context("缺少文档内容")?.as_bytes(),
                existing,
            )
        }
        "markdown_store_image" => {
            let prefs = state.options(0)?;
            let dir = Path::new(required(&prefs, "imageDir")?);
            ensure!(dir.is_absolute() && dir.is_dir(), "图片目录不存在");
            let (mime, body) = required(i, "url")?
                .split_once(";base64,")
                .context("图片格式无效")?;
            let ext = match mime {
                "data:image/png" => "png",
                "data:image/jpeg" => "jpg",
                "data:image/gif" => "gif",
                "data:image/webp" => "webp",
                "data:image/svg+xml" => "svg",
                _ => bail!("无效图片"),
            };
            let path = dir.join(format!("{}.{ext}", uuid::Uuid::new_v4()));
            let bytes = base64::engine::general_purpose::STANDARD.decode(body)?;
            let mut out = tempfile::NamedTempFile::new_in(dir)?;
            out.write_all(&bytes)?;
            out.persist_noclobber(&path)?;
            Ok(json!({"success":true,"filePath":path}))
        }
        "markdown_export" => {
            if i["kind"] != "html" {
                return convert(state, i);
            }
            save(
                state,
                &format!("{}.html", required(i, "title")?),
                required(i, "html")?.as_bytes(),
                None,
            )
        }
        "connections_read_import_config_file" => {
            let Some(p) = FileDialog::new()
                .add_filter("连接配置", &["json"])
                .pick_file()
            else {
                return Ok(json!({"success":false,"canceled":true,"message":"已取消导入"}));
            };
            let mut v: Value = serde_json::from_slice(&fs::read(&p)?)?;
            let entries = v["connections"]
                .as_array_mut()
                .context("连接配置格式错误")?;
            for entry in entries {
                required(entry, "name")?;
                required(entry, "engine")?;
                required(entry, "host")?;
                *entry = json!({"name":entry["name"],"engine":entry["engine"],"host":entry["host"],
                    "port":entry["port"],"username":entry["username"],"defaultDatabase":entry["defaultDatabase"],
                    "groupName":entry["groupName"]});
            }
            Ok(
                json!({"success":true,"connections":v["connections"],"groups":v["groups"],"filePath":p}),
            )
        }
        "connections_export_config" => {
            let ids = array(i, "connectionIds");
            ensure!(!ids.is_empty(), "请先选择要导出的连接");
            let data: Vec<_> = connections::configs(&*lock(&state.db)?, None)?
                .iter().filter(|c| ids.contains(&c["id"]))
                .map(|c| json!({"name":c["name"],"engine":c["engine"],"host":c["host"],
                    "port":c["port"],"username":c["username"],"defaultDatabase":c["defaultDatabase"],
                    "savePassword":false,"groupName":c["groupName"]}))
                .collect();
            ensure!(data.len() == ids.len(), "所选连接已变化，请刷新后重试");
            save(
                state,
                "Nexora-connections.json",
                &serde_json::to_vec_pretty(&json!({"app":"Nexora","connections":data}))?,
                None,
            )
        }
        "connections_import_config" => {
            let mut db = lock(&state.db)?;
            let tx = db.transaction()?;
            for c in array(i, "connections") {
                let mut cfg = c.clone();
                cfg["groupId"] = Value::Null;
                if !text(c, "groupName").is_empty() {
                    let category = if matches!(text(c, "engine"), "RDP" | "SSH") {
                        "ssh"
                    } else {
                        "database"
                    };
                    let name = text(c, "groupName");
                    tx.execute(
                        "INSERT OR IGNORE INTO connection_groups(name,category) VALUES(?,?)",
                        [name, category],
                    )?;
                    cfg["groupId"] = json!(tx.query_row(
                        "SELECT id FROM connection_groups WHERE name=? AND category=?",
                        [name, category],
                        |r| r.get::<_, i64>(0)
                    )?);
                }
                connections::write(&tx, &cfg, None)?;
            }
            tx.commit()?;
            Ok(ok())
        }
        _ => bail!("未识别的文件操作"),
    }
}

pub fn dialog(state: &Backend, key: &str) -> FileDialog {
    let options = state.options(0).unwrap_or_default();
    let path = Path::new(text(&options, key));
    if path.is_absolute() && path.is_dir() {
        FileDialog::new().set_directory(path)
    } else {
        FileDialog::new()
    }
}
pub fn check_update(options: &Value) -> Result<Value> {
    let addr = text(options, "updateUrl").trim();
    ensure!(!addr.is_empty(), "请先在设置中填写更新清单地址");
    let client = reqwest::blocking::Client::builder()
        .https_only(true)
        .timeout(std::time::Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let result = client.get(addr).send()?.error_for_status()?;
    let manifest: Value = serde_json::from_reader(std::io::Read::take(result, 65536))?;
    let latest = semver::Version::parse(required(&manifest, "version")?.trim_start_matches('v'))?;
    let current = semver::Version::parse(env!("CARGO_PKG_VERSION"))?;
    let message = if latest > current {
        format!("发现新版本 {latest}，当前版本 {current}")
    } else {
        format!("当前已是最新版本 {current}")
    };
    Ok(json!({"success":true,"message":message,"available":latest>current}))
}
fn convert(state: &Backend, i: &Value) -> Result<Value> {
    let dir = tempfile::tempdir()?;
    let input = dir.path().join("document.html");
    let html = required(i, "html")?;
    let policy = r#"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">"#;
    fs::write(
        &input,
        format!("<!doctype html><meta charset=utf-8>{policy}{html}"),
    )?;
    let kind = required(i, "kind")?;
    ensure!(matches!(kind, "pdf" | "doc"), "导出格式无效");
    let out = dir.path().join(format!("document.{kind}"));
    if kind == "doc" && cfg!(target_os = "macos") {
        Command::new("/usr/bin/textutil")
            .args(["-convert", "doc", "-noload", "-output"])
            .arg(&out)
            .arg(&input)
            .output()?;
    }
    if kind == "pdf" {
        for program in [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "google-chrome",
            "chromium",
            "msedge.exe",
            "chrome.exe",
        ] {
            if Command::new(program)
                .args([
                    "--headless",
                    "--disable-extensions",
                    "--disable-background-networking",
                    "--disable-javascript",
                    "--no-pdf-header-footer",
                ])
                .arg(format!(
                    "--user-data-dir={}",
                    dir.path().join("profile").display()
                ))
                .arg(format!("--print-to-pdf={}", out.display()))
                .arg(&input)
                .output()
                .is_ok_and(|o| o.status.success())
                && out.is_file()
            {
                break;
            }
        }
    }
    if !out.is_file() {
        for program in [
            "soffice",
            "/Applications/LibreOffice.app/Contents/MacOS/soffice",
        ] {
            if Command::new(program)
                .args(["--headless", "--convert-to", kind, "--outdir"])
                .arg(dir.path())
                .arg(&input)
                .output()
                .is_ok_and(|o| o.status.success())
                && out.is_file()
            {
                break;
            }
        }
    }
    let bytes = fs::read(out)
        .context("导出需要本机安装 Chrome（PDF）或 LibreOffice，macOS 可使用系统 Word 转换器")?;
    ensure!(
        !bytes.is_empty() && (kind != "pdf" || bytes.starts_with(b"%PDF-")),
        "文档转换失败"
    );
    save(
        state,
        &format!("{}.{kind}", required(i, "title")?),
        &bytes,
        None,
    )
}

pub struct Export {
    path: PathBuf,
    temp: tempfile::NamedTempFile,
    last: std::time::Instant,
}
fn export_chunk(state: &Backend, i: &Value) -> Result<Value> {
    let op = required(i, "op")?;
    if op == "begin" {
        let name = Path::new(required(i, "name")?)
            .file_name()
            .context("无效文件名")?
            .to_string_lossy();
        let Some(path) = dialog(state, "downloadDir").set_file_name(name).save_file() else {
            return Ok(cancel());
        };
        let temp = tempfile::NamedTempFile::new_in(path.parent().context("无效保存目录")?)?;
        let token = uuid::Uuid::new_v4().to_string();
        let mut exports = lock(&state.exports)?;
        exports.retain(|_, job| job.last.elapsed().as_secs() < 3600);
        ensure!(exports.len() < 16, "导出任务过多");
        exports.insert(
            token.clone(),
            Export {
                path,
                temp,
                last: std::time::Instant::now(),
            },
        );
        return Ok(json!({"success":true,"token":token}));
    }
    let key = required(i, "token")?;
    let mut exports = lock(&state.exports)?;
    match op {
        "abort" => {
            exports.remove(key);
        }
        "write" => {
            let job = exports.get_mut(key).context("导出任务已结束")?;
            job.temp
                .write_all(i["content"].as_str().context("缺少内容")?.as_bytes())?;
            job.last = std::time::Instant::now();
        }
        "commit" => {
            let job = exports.remove(key).context("导出任务已结束")?;
            job.temp.as_file().sync_all()?;
            job.temp.persist(&job.path)?;
            remember(state, &job.path)?;
            return Ok(json!({"success":true,"filePath":job.path}));
        }
        _ => bail!("导出操作无效"),
    }
    Ok(ok())
}
