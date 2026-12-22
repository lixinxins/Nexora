use crate::*;
use ssh2::{FileStat, OpenFlags, OpenType, RenameFlags, Sftp};
use std::{
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};
const EDIT: u64 = 1024 * 1024;
const PAGE: u64 = 128 * 1024;
fn mode(perm: u32) -> FileStat {
    FileStat {
        perm: Some(perm),
        uid: None,
        gid: None,
        size: None,
        mtime: None,
        atime: None,
    }
}
fn create(fs: &Sftp, path: &Path, bytes: &[u8], perm: u32) -> Result<()> {
    let mut file = fs
        .open_mode(
            path,
            OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUSIVE,
            0o600,
            OpenType::File,
        )
        .context("创建文件失败")?;
    let result = (|| -> Result<()> {
        file.write_all(bytes).context("写入文件失败")?;
        if let Err(err) = file.setstat(mode(perm)) {
            // 部分服务器拒绝 chmod，但创建时的权限已经符合要求。
            if !file
                .stat()
                .ok()
                .and_then(|st| st.perm)
                .is_some_and(|bits| bits & 0o7777 == perm)
            {
                return Err(err).context("设置文件权限失败");
            }
        }
        file.close().context("关闭写入文件失败")?;
        Ok(())
    })();
    if result.is_err() {
        drop(file);
        let _ = fs.unlink(path);
    }
    result
}
fn version(bytes: &[u8]) -> String {
    base64::Engine::encode(
        &base64::engine::general_purpose::STANDARD,
        openssl::sha::sha256(bytes),
    )
}
fn original(fs: &Sftp, path: &Path, expected: &str) -> Result<Vec<u8>> {
    let stat = fs.lstat(path).context("读取文件属性失败")?;
    ensure!(
        stat.is_file() && stat.size.unwrap_or(u64::MAX) <= EDIT,
        "只允许编辑小于等于 1 MiB 的普通文件"
    );
    let mut bytes = vec![];
    fs.open(path)?.take(EDIT + 1).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() as u64 <= EDIT && version(&bytes) == expected,
        "远端文件已改变，请复制修改内容并重新加载"
    );
    Ok(bytes)
}
fn name(value: &str) -> Result<&str> {
    ensure!(
        !value.is_empty() && value != "." && value != ".." && !value.contains(['/', '\0']),
        "无效的文件名"
    );
    Ok(value)
}
// 非首段跳过开头的续字节，末尾不完整字符留给下一段重新读取。
fn page_bounds(bytes: &[u8], offset: u64, size: u64) -> (usize, usize) {
    let start = if offset == 0 {
        0
    } else {
        bytes
            .iter()
            .take(3)
            .take_while(|b| **b & 0xc0 == 0x80)
            .count()
    };
    let mut end = bytes.len();
    if offset + (end as u64) < size {
        if let Err(e) = std::str::from_utf8(&bytes[start..]) {
            if e.error_len().is_none() && e.valid_up_to() > 0 {
                end = start + e.valid_up_to();
            }
        }
    }
    (start, end)
}
fn batch_gbk<'a>(path: &Path, bytes: &'a [u8]) -> Option<std::borrow::Cow<'a, str>> {
    let ext = path.extension()?.to_str()?;
    if !(ext.eq_ignore_ascii_case("bat") || ext.eq_ignore_ascii_case("cmd"))
        || bytes.starts_with(b"\xef\xbb\xbf")
        || std::str::from_utf8(bytes).is_ok()
    {
        return None;
    }
    encoding_rs::GBK.decode_without_bom_handling_and_without_replacement(bytes)
}

fn encode_batch(text: &str) -> Result<std::borrow::Cow<'_, [u8]>> {
    let (bytes, _, errors) = encoding_rs::GBK.encode(text);
    ensure!(!errors, "内容包含 GBK 无法表示的字符，已取消保存");
    Ok(bytes)
}

// SFTP v3 的普通 rename 可能拒绝覆盖。兼容路径中不删除目标，
// 移走原件后只执行不覆盖的重命名，避免覆盖并发创建的文件。
fn replace_file(
    path: &Path,
    tmp: &Path,
    rename: impl Fn(&Path, &Path, RenameFlags) -> std::result::Result<(), ssh2::Error>,
    verify: impl Fn(&Path) -> Result<()>,
) -> Result<Option<PathBuf>> {
    verify(path)?;
    match rename(tmp, path, RenameFlags::OVERWRITE | RenameFlags::ATOMIC) {
        Ok(()) => return Ok(None),
        Err(err) if matches!(err.code(), ssh2::ErrorCode::SFTP(4 | 8 | 11)) => {}
        Err(err) => return Err(err).context("替换远端文件失败"),
    }
    let rollback = path.with_file_name(format!(".nexora-{}.rollback", uuid::Uuid::new_v4()));
    let move_file = |src: &Path, dst: &Path| rename(src, dst, RenameFlags::empty());
    move_file(path, &rollback).with_context(|| {
        format!(
            "暂存原文件失败，请检查目录权限、文件占用和暂存路径 {}",
            rollback.display()
        )
    })?;
    let install = verify(&rollback).and_then(|()| move_file(tmp, path).context("新文件改名失败"));
    if let Err(err) = install {
        if let Err(restore) = move_file(&rollback, path) {
            bail!(
                "保存失败（{err:#}），无法确认恢复结果（{restore}），请检查原路径和暂存文件 {}",
                rollback.display()
            );
        }
        return Err(err).context("保存失败，原文件已恢复");
    }
    Ok(Some(rollback))
}

pub fn handle(fs: &Sftp, i: &Value) -> Result<Value> {
    let path = Path::new(required(i, "path")?);
    ensure!(
        path.is_absolute()
            && !path
                .components()
                .any(|x| matches!(x, std::path::Component::ParentDir)),
        "无效路径"
    );
    let stat = fs.lstat(path).context("读取文件属性失败")?;
    match required(i, "op")? {
        "mkdir" | "create" => {
            ensure!(stat.is_dir(), "请选择目录");
            let dest = path.join(name(required(i, "name")?)?);
            if i["op"] == "mkdir" {
                fs.mkdir(&dest, 0o755)?
            } else {
                create(fs, &dest, &[], 0o600)?
            }
        }
        "chmod" => {
            ensure!(stat.is_dir() || stat.is_file(), "不支持链接");
            let value = required(i, "mode")?;
            ensure!(
                value.len() == 3 && value.bytes().all(|b| matches!(b, b'0'..=b'7')),
                "请输入三位八进制权限"
            );
            fs.setstat(path, mode(u32::from_str_radix(value, 8)?))?;
        }
        "read" => {
            ensure!(stat.is_file(), "仅支持普通文件");
            let size = stat.size.context("无法获取文件大小")?;
            let full = size <= EDIT && i["page"] != true;
            let offset = if full {
                0
            } else if i["tail"] == true {
                size.saturating_sub(PAGE)
            } else {
                i["offset"].as_u64().unwrap_or(0).min(size)
            };
            let mut f = fs.open(path)?;
            f.seek(SeekFrom::Start(offset))?;
            let mut bytes = vec![];
            f.take(if full { EDIT + 1 } else { PAGE })
                .read_to_end(&mut bytes)?;
            ensure!(!bytes.contains(&0), "二进制文件请下载查看");
            let (start, end) = if full {
                (0, bytes.len())
            } else {
                page_bounds(&bytes, offset, size)
            };
            let bytes = &bytes[start..end];
            let offset = offset + start as u64;
            let utf8 = std::str::from_utf8(bytes).is_ok();
            let gbk = batch_gbk(path, bytes);
            // 仅允许能无损还原原始字节的文件进入编辑模式。
            let editable = full
                && bytes.len() as u64 == size
                && (utf8
                    || gbk.as_deref().is_some_and(|text| {
                        encode_batch(text).is_ok_and(|encoded| encoded.as_ref() == bytes)
                    }));
            let encoding = if gbk.is_some() {
                Some("GBK")
            } else {
                utf8.then_some("UTF-8")
            };
            let content = gbk.unwrap_or_else(|| String::from_utf8_lossy(bytes));
            return Ok(json!({
                "success":true, "content":content, "size":size, "offset":offset,
                "end":offset+bytes.len() as u64, "encoding":encoding, "utf8":utf8,
                "version":editable.then(|| version(bytes))
            }));
        }
        "save" => {
            let expected = required(i, "version")?;
            let text = i["content"].as_str().context("缺少文本")?;
            let old = original(fs, path, expected).context("读取并核对原文件失败")?;
            let encoded;
            let bytes = if let Some(previous) = batch_gbk(path, &old) {
                ensure!(
                    encode_batch(&previous)?.as_ref() == old.as_slice(),
                    "原文件无法无损转码"
                );
                encoded = encode_batch(text)?;
                encoded.as_ref()
            } else {
                ensure!(std::str::from_utf8(&old).is_ok(), "无法确认原文件编码");
                text.as_bytes()
            };
            ensure!(
                bytes.len() as u64 <= EDIT && !bytes.contains(&0),
                "只允许保存 1 MiB 内的文本"
            );
            let perm = stat.perm.context("无法确认原文件权限")?;
            ensure!(perm & 0o7000 == 0, "带特殊权限的文件不支持替换");
            let perm = perm & 0o777;
            let tmp = path.with_file_name(format!(".nexora-{}.part", uuid::Uuid::new_v4()));
            create(fs, &tmp, bytes, perm).context("写入临时文件失败")?;
            let mut backup = None;
            let mut warning = None;
            let result = (|| -> Result<()> {
                let dest = fs.lstat(&tmp).context("检查临时文件失败")?;
                ensure!(
                    dest.uid == stat.uid && dest.gid == stat.gid,
                    "替换会改变属主或组，已取消保存"
                );
                if i["backup"] == true {
                    let copy = path.with_file_name(format!(
                        "{}.{}.bak",
                        path.file_name().context("路径错误")?.to_string_lossy(),
                        uuid::Uuid::new_v4()
                    ));
                    create(fs, &copy, &old, 0o600).context("创建备份失败")?;
                    backup = Some(copy);
                }
                let rollback = replace_file(
                    path,
                    &tmp,
                    |src, dst, flags| fs.rename(src, dst, Some(flags)),
                    |candidate| {
                        original(fs, candidate, expected).context("替换前核对原文件失败")?;
                        let current = fs.lstat(candidate).context("核对原文件权限失败")?;
                        ensure!(
                            current.perm == stat.perm
                                && current.uid == stat.uid
                                && current.gid == stat.gid,
                            "原文件权限或属主已变更，已取消保存"
                        );
                        Ok(())
                    },
                )?;
                if let Some(saved) = rollback {
                    if let Err(err) = fs.unlink(&saved) {
                        warning = Some(format!("未能清理原文件副本 {}（{err}）", saved.display()));
                    }
                }
                Ok(())
            })();
            if result.is_err() {
                let _ = fs.unlink(&tmp);
            }
            result?;
            return Ok(
                json!({"success":true,"version":version(bytes),"size":bytes.len(),"backup":backup,"warning":warning}),
            );
        }
        _ => bail!("不支持此文件操作"),
    }
    Ok(ok())
}
pub fn collect_upload(
    fs: &Sftp,
    local: &Path,
    remote: &Path,
    files: &mut Vec<(PathBuf, PathBuf, bool)>,
    depth: usize,
    canceled: &dyn Fn() -> bool,
) -> Result<()> {
    ensure!(!canceled(), "上传已取消");
    ensure!(depth < 64, "目录嵌套过深");
    let meta = local.symlink_metadata()?;
    ensure!(!meta.is_symlink(), "请移除符号链接后上传");
    if meta.is_file() {
        files.push((local.to_owned(), remote.to_owned(), false));
        return Ok(());
    }
    ensure!(meta.is_dir(), "不支持特殊文件");
    fs.mkdir(remote, 0o755)
        .context("不能创建目录，请检查同名目录或权限")?;
    for item in local.read_dir()? {
        let item = item?;
        collect_upload(
            fs,
            &item.path(),
            &remote.join(item.file_name()),
            files,
            depth + 1,
            canceled,
        )?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn boundaries() {
        let bytes = "文件日志".as_bytes();
        assert_eq!(page_bounds(&bytes[..8], 0, 12), (0, 6));
        assert_eq!(page_bounds(&bytes[2..], 2, 12), (1, 10));
        assert_eq!(page_bounds(&bytes[1..11], 1, 12), (2, 8));
    }
    #[test]
    fn safe_names() {
        for s in ["", "..", ".", "a/b", "x\0y"] {
            assert!(name(s).is_err())
        }
        assert!(name("目录_1").is_ok());
    }
    #[test]
    fn distinguish_changes() {
        assert_ne!(version(b"abc"), version(b"abd"));
    }
}

#[cfg(test)]
mod batch_encoding_tests {
    use super::*;

    #[test]
    fn chinese_batch_round_trip() {
        let bytes = b"echo \xd6\xd0\xce\xc4\r\n";
        for path in ["run.BAT", "run.cmd"] {
            let text = batch_gbk(Path::new(path), bytes).unwrap();
            assert_eq!(text, "echo 中文\r\n");
            assert_eq!(encode_batch(&text).unwrap().as_ref(), bytes);
            assert_eq!(encode_batch("echo 中").unwrap().as_ref(), b"echo \xd6\xd0");
        }
        assert!(encode_batch("echo 😀").is_err());
        assert!(batch_gbk(Path::new("run.txt"), bytes).is_none());
    }

    #[test]
    fn preserve_utf8_and_reject_truncated_gbk() {
        for text in ["echo 中文", "echo hello", "\u{feff}echo 中文"] {
            assert!(batch_gbk(Path::new("run.bat"), text.as_bytes()).is_none());
        }
        assert!(batch_gbk(Path::new("run.bat"), b"echo \xd6").is_none());
    }
}

#[cfg(test)]
mod save_tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::HashMap;

    fn failure(code: i32) -> ssh2::Error {
        ssh2::Error::new(ssh2::ErrorCode::SFTP(code), "failure")
    }

    #[test]
    fn v3_save_and_recovery() {
        let path = Path::new("/run.bat");
        let tmp = Path::new("/new.part");
        for scenario in ["success", "changed", "write_failed", "occupied"] {
            let files = RefCell::new(HashMap::from([
                (path.to_owned(), "old"),
                (tmp.to_owned(), "new"),
            ]));
            let result = replace_file(
                path,
                tmp,
                |src, dst, flags| {
                    let mut files = files.borrow_mut();
                    if !flags.is_empty() {
                        assert_eq!((src, dst), (tmp, path));
                        return Err(failure(4));
                    }
                    if src == tmp && scenario == "write_failed" {
                        return Err(failure(4));
                    }
                    if files.contains_key(dst) {
                        return Err(failure(11));
                    }
                    let value = files.remove(src).unwrap();
                    files.insert(dst.to_owned(), value);
                    Ok(())
                },
                |candidate| {
                    assert_eq!(files.borrow()[candidate], "old");
                    if candidate != path {
                        if scenario == "changed" {
                            bail!("version changed");
                        }
                        if scenario == "occupied" {
                            files.borrow_mut().insert(path.to_owned(), "other");
                        }
                    }
                    Ok(())
                },
            );
            let files = files.borrow();
            match scenario {
                "success" => {
                    assert_eq!(files[path], "new");
                    assert_eq!(files[&result.unwrap().unwrap()], "old");
                }
                "occupied" => {
                    assert_eq!(files[path], "other");
                    let saved = files.iter().find(|(_, value)| **value == "old").unwrap().0;
                    assert!(
                        result
                            .unwrap_err()
                            .to_string()
                            .contains(saved.to_str().unwrap())
                    );
                }
                _ => {
                    assert_eq!(files[path], "old");
                    assert!(result.unwrap_err().to_string().contains("已恢复"));
                }
            }
        }
    }

    #[test]
    fn no_fallback_on_success_or_access_denied() {
        for denied in [false, true] {
            let result = replace_file(
                Path::new("/target"),
                Path::new("/tmp"),
                |_, _, flags| {
                    assert!(flags.contains(RenameFlags::ATOMIC));
                    if denied { Err(failure(3)) } else { Ok(()) }
                },
                |_| Ok(()),
            );
            assert_eq!(result.is_err(), denied);
        }
    }
}
