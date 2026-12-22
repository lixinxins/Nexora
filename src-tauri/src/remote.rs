use crate::*;
use base64::Engine;
use rfd::{MessageButtons, MessageDialog, MessageDialogResult};
use ssh2::{CheckResult, KnownHostFileKind, Session};
use std::{
    io::{Read, Write},
    net::{TcpStream, ToSocketAddrs},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::Duration,
};
use tauri::ipc::Channel;

pub fn tcp(c: &Value) -> Result<TcpStream> {
    let port: u16 = c["port"].as_u64().context("缺少端口")?.try_into()?;
    for addr in (required(c, "host")?, port).to_socket_addrs()? {
        if let Ok(stream) = TcpStream::connect_timeout(
            &addr,
            Duration::from_secs(
                c["preferences"]["connectTimeout"]
                    .as_u64()
                    .unwrap_or(15)
                    .clamp(1, 600),
            ),
        ) {
            return Ok(stream);
        }
    }
    bail!("连接服务器超时或端口不可达")
}
pub fn login(c: &Value) -> Result<Session> {
    login_progress(c, |_| Ok(()))
}
fn login_progress(c: &Value, stage: impl Fn(&str) -> Result<()>) -> Result<Session> {
    stage("建立网络连接")?;
    let mut sess = Session::new()?;
    sess.set_timeout(
        c["preferences"]["connectTimeout"]
            .as_u64()
            .unwrap_or(30)
            .clamp(1, 600) as u32
            * 1000,
    );
    sess.set_tcp_stream(tcp(c)?);
    stage("SSH 协议握手")?;
    sess.handshake()?;
    stage("验证主机指纹")?;
    let mut known = sess.known_hosts()?;
    let path = dirs::home_dir()
        .context("未找到用户目录")?
        .join(".ssh/known_hosts");
    if path.try_exists()? {
        known.read_file(&path, KnownHostFileKind::OpenSSH)?;
    }
    let host = required(c, "host")?;
    let port = c["port"].as_u64().context("端口错误")? as u16;
    let (key, _) = sess.host_key().context("未收到 SSH 主机密钥")?;
    match known.check_port(host, port, key) {
        CheckResult::Match => (),
        CheckResult::NotFound => {
            let fp = base64::engine::general_purpose::STANDARD_NO_PAD.encode(
                sess.host_key_hash(ssh2::HashType::Sha256)
                    .context("无法读取指纹")?,
            );
            let accepted = MessageDialog::new()
                .set_title("确认 SSH 主机指纹")
                .set_description(format!(
                    "{host}:{port}\nSHA256:{fp}\n请与管理员提供的指纹核对。仅信任本次连接？"
                ))
                .set_buttons(MessageButtons::OkCancel)
                .show();
            ensure!(accepted == MessageDialogResult::Ok, "未信任此主机")
        }
        _ => bail!("SSH 主机密钥与 known_hosts 不符，已停止登录"),
    }
    stage("正在验证登录身份")?;
    let ssh = &c["ssh"];
    let user = required(c, "username")?;
    if ssh["authType"] == "privateKey" {
        let pass = text(ssh, "passphrase");
        sess.userauth_pubkey_file(
            user,
            None,
            Path::new(required(ssh, "privateKeyPath")?),
            (!pass.is_empty()).then_some(pass),
        )?;
    } else {
        let password = text(ssh, "password");
        sess.userauth_password(
            user,
            if password.is_empty() {
                text(c, "password")
            } else {
                password
            },
        )?;
    }
    ensure!(sess.authenticated(), "SSH 身份验证失败");
    Ok(sess)
}

enum Input {
    Write(Vec<u8>),
    Size(u32, u32),
}
pub struct Terminal {
    pub conn: i64,
    input: mpsc::Sender<Input>,
    event: Channel<Value>,
    files: Mutex<Option<Session>>,
    monitor: Mutex<Option<Session>>,
    cancel: AtomicBool,
    ended: Arc<AtomicBool>,
}
impl Drop for Terminal {
    fn drop(&mut self) {
        self.ended.store(true, Ordering::Release);
    }
}
fn terminal(
    conn: i64,
    c: &Value,
    event: Channel<Value>,
    valid: impl Fn() -> bool,
) -> Result<Terminal> {
    let stage = |msg: &str| -> Result<()> {
        ensure!(valid(), "连接已取消");
        event.send(json!({"type":"stage","data":msg}))?;
        Ok(())
    };
    let sess = login_progress(c, &stage).context("SSH 登录失败，请检查网络、指纹和认证方式")?;
    stage("正在初始化终端")?;
    let mut channel = sess.channel_session()?;
    channel.request_pty("xterm-256color", None, Some((100, 32, 0, 0)))?;
    channel.shell()?;
    let alive = c["preferences"]["sshAlive"] != false;
    if alive {
        sess.set_keepalive(true, 30);
    }
    sess.set_blocking(false);
    let (input, rx) = mpsc::channel();
    let ended = Arc::new(AtomicBool::new(false));
    let terminal = Terminal {
        conn,
        input,
        event: event.clone(),
        files: Mutex::new(None),
        monitor: Mutex::new(None),
        cancel: AtomicBool::new(false),
        ended: ended.clone(),
    };
    std::thread::spawn(move || {
        let mut buf = [0; 16384];
        let mut output = vec![];
        let mut pending: Vec<u8> = vec![];
        while !channel.eof() && !ended.load(Ordering::Acquire) {
            if alive && sess.keepalive_send().is_err() {
                break;
            }
            for m in rx.try_iter() {
                match m {
                    Input::Write(bytes) => pending.extend(bytes),
                    Input::Size(cols, rows) => {
                        let _ = channel.request_pty_size(cols, rows, None, None);
                    }
                }
            }
            if !pending.is_empty() {
                match channel.write(&pending) {
                    Ok(n) => {
                        pending.drain(..n);
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => (),
                    Err(_) => break,
                }
            }
            match channel.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    output.extend_from_slice(&buf[..n]);
                    let end = match std::str::from_utf8(&output) {
                        Err(e) if e.error_len().is_none() => e.valid_up_to(),
                        _ => output.len(),
                    };
                    if end > 0 {
                        if event.send(json!({"type":"output","data":String::from_utf8_lossy(&output[..end])})).is_err(){break}
                        output.drain(..end);
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(12))
                }
                Err(_) => break,
            }
        }
        ended.store(true, Ordering::Release);
        let _ = channel.close();
        let _ = event.send(json!({"type":"closed"}));
    });
    Ok(terminal)
}

fn stream(
    t: &Terminal,
    mut src: impl Read,
    mut dest: impl Write,
    name: &str,
    len: u64,
    upload: bool,
) -> Result<()> {
    let mut buf = [0u8; 65536];
    let mut done = 0;
    let mut last = None::<std::time::Instant>;
    loop {
        ensure!(
            !t.cancel.load(Ordering::Acquire) && !t.ended.load(Ordering::Acquire),
            "传输已取消"
        );
        let n = src.read(&mut buf)?;
        if n == 0 {
            break;
        }
        dest.write_all(&buf[..n])?;
        done += n as u64;
        if done < len && last.is_some_and(|tick| tick.elapsed() < Duration::from_millis(100)) {
            continue;
        }
        last = Some(std::time::Instant::now());
        let _ = t.event.send(
            json!({"type":if upload{"uploadProgress"}else{"downloadProgress"},"data":{
            "fileName":name,"fileCount":1,"fileIndex":1,"totalBytes":len,"transferredBytes":done,
            "phase":if upload{"uploading"}else{"downloading"}}}),
        );
    }
    ensure!(len == 0 || done == len, "传输期间源文件长度发生变化");
    dest.flush()?;
    Ok(())
}

fn info(sess: &Session, dynamic: bool) -> Result<Value> {
    let mut ch = sess.channel_session()?;
    ch.exec(&format!(
        "full={}\n{}",
        if dynamic { 0 } else { 1 },
        include_str!("ssh_metrics.sh")
    ))?;
    let mut raw = String::new();
    ch.take(1024 * 1024).read_to_string(&mut raw)?;
    parse_info(&raw, dynamic)
}
fn parse_info(raw: &str, dynamic: bool) -> Result<Value> {
    let mut lines = raw.lines().skip_while(|s| *s != "@sample").skip(1);
    let values = |line: Option<&str>| {
        line.unwrap_or("")
            .split_whitespace()
            .filter_map(|v| v.parse::<f64>().ok())
            .collect::<Vec<_>>()
    };
    let cpu = values(lines.next());
    let net = values(lines.next());
    let disk = values(lines.next());
    let mem = values(lines.next());
    let load = values(lines.next());
    ensure!(
        cpu.len() == 3 && mem.len() == 5 && load.len() >= 3,
        "需要可读取 /proc 的 Linux 系统，请检查系统与权限"
    );
    let mut result = json!({"sample":{"total":cpu[0],"idle":cpu[1],"time":cpu[2],"rx":net.first(),"tx":net.get(1),"read":disk.first(),"write":disk.get(1)},
 "memory":{"total":mem[0],"used":mem[1],"available":mem[2]},"swap":{"total":mem[3],"used":mem[4]},
 "load":{"load1":load[0],"load5":load[1],"load15":load[2]},"uptime":lines.next()});
    let (mut disks, mut procs, mut containers) = (vec![], vec![], Vec::<Value>::new());
    let mut section = "";
    while let Some(line) = lines.next() {
        if line == "@base" {
            result["os"] = json!(lines.next());
            result["cpuModel"] = json!(lines.next());
            result["cores"] = json!(lines.next());
            result["users"] = json!(lines.next());
            continue;
        }
        if line.starts_with('@') {
            section = line;
            continue;
        }
        let v = line.split_whitespace().collect::<Vec<_>>();
        match section{
 "@disk" if v.len()>=6=>disks.push(json!({"source":v[0],"size":v[1],"used":v[2],"avail":v[3],"percent":v[4],"mountpoint":v[5..].join(" ")})),
 "@proc" if v.len()>=5=>procs.push(json!({"pid":v[0],"user":v[1],"cpu":v[2],"mem":v[3],"command":v[4..].join(" ")})),
 "@docker"|"@usage"=>{let c=line.splitn(3,'|').collect::<Vec<_>>();if c.len()==3{if section=="@docker"{containers.push(json!({"name":c[0],"image":c[1],"status":c[2]}))}else if let Some(row)=containers.iter_mut().find(|r|r["name"]==c[0]){row["usage"]=json!(format!("{} · {}",c[1],c[2]))}}},
 _=>()
 }
    }
    result["topProcesses"] = json!(procs);
    if !dynamic {
        result["disks"] = json!(disks);
        result["dockerContainers"] = json!(containers);
    }
    Ok(result)
}
fn download_tree(
    t: &Terminal,
    fs: &ssh2::Sftp,
    src: &Path,
    dst: &Path,
    depth: usize,
) -> Result<()> {
    ensure!(depth < 64, "远程目录过深");
    for (p, stat) in fs.readdir(src)? {
        ensure!(!t.cancel.load(Ordering::Acquire), "传输已取消");
        let leaf = p.file_name().context("无效文件路径")?;
        ensure!(
            p.parent() == Some(src) && !leaf.to_string_lossy().contains(['\\', ':']),
            "文件路径越界"
        );
        let dest = dst.join(leaf);
        if stat.is_dir() {
            std::fs::create_dir(&dest)?;
            download_tree(t, fs, &p, &dest, depth + 1)?;
        } else {
            ensure!(stat.is_file(), "不下载符号链接和特殊文件");
            stream(
                t,
                fs.open(&p)?,
                std::fs::File::create_new(&dest)?,
                &leaf.to_string_lossy(),
                stat.size.unwrap_or_default(),
                false,
            )?;
        }
    }
    Ok(())
}
fn sftp(state: &Backend, t: &Terminal, cmd: &str, i: &Value) -> Result<Value> {
    let mut guard = lock(if cmd == "ssh_get_server_info" {
        &t.monitor
    } else {
        &t.files
    })?;
    if guard.is_none() {
        *guard = Some(login(&connections::credentials(state, t.conn, None)?)?);
    }
    let sess = guard.as_ref().context("会话已结束")?;
    if cmd == "ssh_get_server_info" {
        let result = info(sess, i["dynamic"] == true);
        if result.is_err() {
            *guard = None;
        }
        return result;
    }
    ensure!(!t.ended.load(Ordering::Acquire), "SSH 已断开");
    let fs = match sess.sftp() {
        Ok(fs) => fs,
        Err(e) => {
            *guard = None;
            return Err(e.into());
        }
    };
    if cmd == "ssh_file_action" {
        return ssh_files::handle(&fs, i);
    }
    t.cancel.store(false, Ordering::Release);
    if cmd == "ssh_list_files" {
        let name = text(i, "path");
        let path = fs.realpath(Path::new(if name.is_empty() || name == "~" {
            "."
        } else {
            name
        }))?;
        let mut entries = vec![];
        for (p, s) in fs.readdir(&path)? {
            entries.push(json!({"name":p.file_name().unwrap_or_default().to_string_lossy(),"path":p,"size":s.size,"mode":s.perm.map(|v|format!("{:03o}",v&0o777)),
                "type":if s.is_dir(){"directory"}else{"file"},"modifiedAt":s.mtime.unwrap_or_default()*1000}));
        }
        return Ok(json!({"success":true,"path":path,"entries":entries}));
    }
    if matches!(
        cmd,
        "ssh_upload_files" | "ssh_upload_file_path" | "ssh_upload_directory"
    ) {
        let paths = if cmd == "ssh_upload_directory" {
            rfd::FileDialog::new().pick_folder().into_iter().collect()
        } else if cmd == "ssh_upload_files" {
            rfd::FileDialog::new().pick_files().unwrap_or_default()
        } else {
            vec![PathBuf::from(required(i, "localPath")?)]
        };
        if paths.is_empty() {
            return Ok(files::cancel());
        }
        let options = state.options(t.conn)?;
        let limit = options["concurrency"].as_u64().unwrap_or(3).clamp(1, 10) as usize;
        let dir = Path::new(required(i, "remotePath")?);
        let first = paths[0]
            .file_name()
            .context("无效文件名")?
            .to_string_lossy();
        let label = if paths.len() == 1 {
            first.into_owned()
        } else {
            format!("{first} 等 {} 项", paths.len())
        };
        let uploaded = std::sync::atomic::AtomicU64::new(0);
        let mut names = std::collections::HashSet::new();
        let mut tasks = vec![];
        for path in &paths {
            let leaf = path.file_name().context("无效文件名")?;
            ensure!(names.insert(leaf.to_owned()), "选择了同名文件，请分开上传");
            let dest = dir.join(leaf);
            if path.is_dir() {
                ssh_files::collect_upload(&fs, path, &dest, &mut tasks, 0, &|| {
                    t.cancel.load(Ordering::Acquire) || t.ended.load(Ordering::Acquire)
                })?;
                continue;
            }
            let overwrite = match fs.lstat(&dest) {
                Ok(stat) => {
                    ensure!(stat.is_file(), "远程同名目录或链接不能覆盖");
                    if options["overwriteConfirm"] != false {
                        let answer = MessageDialog::new()
                            .set_title("覆盖远程文件")
                            .set_description(format!("确认替换 {}？", dest.display()))
                            .set_buttons(MessageButtons::OkCancel)
                            .show();
                        if answer != MessageDialogResult::Ok {
                            return Ok(files::cancel());
                        }
                    }
                    true
                }
                Err(e) if e.code() == ssh2::ErrorCode::SFTP(2) => false,
                Err(e) => return Err(e.into()),
            };
            tasks.push((path.clone(), dest, overwrite));
        }
        for chunk in tasks.chunks(limit) {
            ensure!(
                !t.cancel.load(Ordering::Acquire) && !t.ended.load(Ordering::Acquire),
                "上传已取消"
            );
            std::thread::scope(|scope| -> Result<()> {
                let mut jobs = vec![];
                for (path, dest, replace) in chunk {
                    let fs = &fs;
                    let uploaded = &uploaded;
                    jobs.push(scope.spawn(move || -> Result<()> {
                        let file = std::fs::File::open(path)?;
                        let size = file.metadata()?.len();
                        let tmp =
                            dest.with_file_name(format!(".nexora-{}.part", uuid::Uuid::new_v4()));
                        let mut target = fs.open_mode(
                            &tmp,
                            ssh2::OpenFlags::WRITE
                                | ssh2::OpenFlags::CREATE
                                | ssh2::OpenFlags::EXCLUSIVE,
                            0o600,
                            ssh2::OpenType::File,
                        )?;
                        let result = (|| -> Result<()> {
                            stream(
                                t,
                                file,
                                &mut target,
                                &path.file_name().unwrap_or_default().to_string_lossy(),
                                size,
                                true,
                            )?;
                            target.close()?;
                            let flags = if *replace {
                                ssh2::RenameFlags::OVERWRITE | ssh2::RenameFlags::ATOMIC
                            } else {
                                ssh2::RenameFlags::empty()
                            };
                            fs.rename(&tmp, dest, Some(flags))?;
                            uploaded.fetch_add(size, Ordering::Relaxed);
                            Ok(())
                        })();
                        if result.is_err() {
                            drop(target);
                            let _ = fs.unlink(&tmp);
                        }
                        result
                    }));
                }
                for job in jobs {
                    job.join().map_err(|_| anyhow::anyhow!("上传任务异常"))??;
                }
                Ok(())
            })?;
        }
        return Ok(
            json!({"success":true,"message":"上传完成","fileName":label,"localPaths":paths,"bytes":uploaded.load(Ordering::Relaxed)}),
        );
    }
    let path = Path::new(required(&i["entry"], "path")?);
    let name = path
        .file_name()
        .context("不能操作根目录")?
        .to_string_lossy();
    match cmd {
        "ssh_delete_file" => {
            if fs.lstat(path)?.is_dir() {
                fs.rmdir(path)?
            } else {
                fs.unlink(path)?
            }
        }
        "ssh_rename_file" => {
            let next = required(i, "newName")?;
            ensure!(
                next != "." && next != ".." && !next.contains('/'),
                "无效文件名"
            );
            fs.rename(
                path,
                &path.with_file_name(next),
                Some(ssh2::RenameFlags::empty()),
            )?;
        }
        "ssh_download_file" | "ssh_open_file" => {
            let meta = fs.stat(path)?;
            let dialog = files::dialog(state, "downloadDir");
            if meta.is_dir() {
                let Some(folder) = dialog.pick_folder() else {
                    return Ok(files::cancel());
                };
                let tmp = tempfile::tempdir_in(&folder)?;
                download_tree(t, &fs, path, tmp.path(), 0)?;
                let dest = folder.join(name.as_ref());
                ensure!(!dest.try_exists()?, "目标文件夹已存在，请更换目录");
                std::fs::rename(tmp.path(), &dest)?;
                return Ok(json!({"success":true,"localPath":dest,"message":"目录下载完成"}));
            }
            ensure!(meta.is_file(), "不是普通文件");
            let open = cmd == "ssh_open_file";
            let scratch = if open {
                Some(tempfile::tempdir()?)
            } else {
                None
            };
            let dest = if let Some(dir) = &scratch {
                let ext = path
                    .extension()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_ascii_lowercase();
                ensure!(
                    matches!(
                        ext.as_str(),
                        "txt"
                            | "md"
                            | "png"
                            | "jpg"
                            | "jpeg"
                            | "pdf"
                            | "webp"
                            | "gif"
                            | "log"
                            | "json"
                            | "csv"
                    ),
                    "该类型请先下载，再手动打开"
                );
                dir.path().join(name.as_ref())
            } else {
                let Some(path) = dialog.set_file_name(name.to_string()).save_file() else {
                    return Ok(files::cancel());
                };
                path
            };
            let mut tmp = tempfile::NamedTempFile::new_in(dest.parent().context("保存目录无效")?)?;
            stream(
                t,
                fs.open(path)?,
                &mut tmp,
                &name,
                meta.size.unwrap_or_default(),
                false,
            )?;
            tmp.persist(&dest)?;
            if let Some(dir) = scratch {
                files::launch(&dest, false)?;
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(3600));
                    drop(dir);
                });
                return Ok(
                    json!({"success":true,"localPath":dest,"message":"已打开临时副本，编辑后请另存"}),
                );
            }
            return Ok(json!({"success":true,"localPath":dest,"message":"下载完成"}));
        }
        _ => bail!("不支持的远程文件操作"),
    }
    Ok(ok())
}

pub fn dispatch(
    state: &Backend,
    cmd: &str,
    i: &Value,
    event: Option<Channel<Value>>,
) -> Result<Value> {
    let key = required(i, "sessionId")?;
    if cmd == "ssh_connect" {
        let conn = id(i)?;
        let c = connections::credentials(state, conn, None)?;
        ensure!(c["engine"] == "SSH", "请选择 SSH 连接");
        let event = event.context("缺少终端通道")?;
        let token = uuid::Uuid::new_v4().to_string();
        lock(&state.pending_ssh)?.insert(key.to_owned(), token.clone());
        let result = terminal(conn, &c, event, || {
            state
                .pending_ssh
                .lock()
                .is_ok_and(|m| m.get(key) == Some(&token))
        });
        let mut pending = lock(&state.pending_ssh)?;
        ensure!(pending.get(key) == Some(&token), "连接已取消");
        pending.remove(key);
        lock(&state.terminals)?.insert(key.to_owned(), Arc::new(result?));
        return Ok(ok());
    }
    if cmd == "ssh_disconnect" {
        lock(&state.pending_ssh)?.remove(key);
        if let Some(t) = lock(&state.terminals)?.remove(key) {
            t.cancel.store(true, Ordering::Release);
            t.ended.store(true, Ordering::Release);
        }
        return Ok(ok());
    }
    let t = lock(&state.terminals)?
        .get(key)
        .cloned()
        .context("SSH 已断开")?;
    ensure!(!t.ended.load(Ordering::Acquire), "终端已断开");
    match cmd {
        "ssh_write" => t
            .input
            .send(Input::Write(text(i, "text").as_bytes().to_owned()))
            .map_err(|_| anyhow::anyhow!("终端已关闭"))?,
        "ssh_resize" => t
            .input
            .send(Input::Size(
                i["cols"].as_u64().unwrap_or(80) as u32,
                i["rows"].as_u64().unwrap_or(24) as u32,
            ))
            .map_err(|_| anyhow::anyhow!("终端已关闭"))?,
        "ssh_cancel_file_transfer" => t.cancel.store(true, Ordering::Release),
        _ => return sftp(state, &t, cmd, i),
    }
    Ok(ok())
}

// 每条数据库连接独占一个仅监听本机的单次转发端口，关闭数据库套接字时结束转发。
pub fn forward(c: &Value, timeout: Duration) -> Result<u16> {
    let mut ssh = c["ssh"].clone();
    ssh["ssh"] = c["ssh"].clone();
    ssh["preferences"] = c["preferences"].clone();
    let sess = login(&ssh)?;
    let mut channel = sess.channel_direct_tcpip(
        required(c, "host")?,
        c["port"].as_u64().context("缺少数据库端口")?.try_into()?,
        None,
    )?;
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    sess.set_blocking(false);
    fn pump(src: &mut impl Read, dst: &mut impl Write, buf: &mut Vec<u8>) -> std::io::Result<bool> {
        if buf.is_empty() {
            let mut bytes = [0; 32768];
            match src.read(&mut bytes) {
                Ok(0) => return Err(std::io::ErrorKind::UnexpectedEof.into()),
                Ok(n) => buf.extend_from_slice(&bytes[..n]),
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => return Ok(false),
                Err(e) => return Err(e),
            }
        }
        match dst.write(buf) {
            Ok(0) => Err(std::io::ErrorKind::WriteZero.into()),
            Ok(n) => {
                buf.drain(..n);
                Ok(true)
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => Ok(false),
            Err(e) => Err(e),
        }
    }
    std::thread::spawn(move || -> std::io::Result<()> {
        let start = std::time::Instant::now();
        let mut socket = loop {
            match listener.accept() {
                Ok((s, _)) => break s,
                Err(e)
                    if e.kind() == std::io::ErrorKind::WouldBlock && start.elapsed() < timeout =>
                {
                    std::thread::sleep(Duration::from_millis(4))
                }
                Err(e) => return Err(e),
            }
        };
        drop(listener);
        socket.set_nodelay(true)?;
        socket.set_nonblocking(true)?;
        let (mut up, mut down) = (vec![], vec![]);
        loop {
            let a = pump(&mut socket, &mut channel, &mut up)?;
            let b = pump(&mut channel, &mut socket, &mut down)?;
            if !a && !b {
                std::thread::sleep(Duration::from_millis(2));
            }
        }
    });
    Ok(port)
}

#[cfg(test)]
mod monitor_tests {
    use super::*;
    #[test]
    fn full_and_delta() {
        let raw = "@sample\n1000 850 10.5\n400 100\n100 600\n1024 256 768 0 0\n0.3 0.2 0.1\nup 3 days\n@proc\n1 root 1.0 0.2 init\n@base\nLinux\nCPU\n2\nuser\n@disk\n/dev/a 1G 20M 980M 2% /\n@docker\nweb|alpine|Up\n@usage\nweb|1%|4MiB\n";
        let value = parse_info(raw, false).unwrap();
        assert_eq!(value["sample"]["time"], 10.5);
        assert_eq!(value["dockerContainers"][0]["usage"], "1% · 4MiB");
        assert_eq!(value["topProcesses"][0]["command"], "init");
        assert!(parse_info(raw, true).unwrap().get("disks").is_none());
        assert!(parse_info("unsupported", false).is_err());
    }
}
