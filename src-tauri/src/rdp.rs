// Each tab owns an independent protocol task and a bounded input queue.
// Only state transitions use JSON. Canvas pulls one coalesced RGBA rectangle at a time.
use crate::*;
use ironrdp_client::{
    config::{ClipboardType, ConfigBuilder, Destination, TransportKind},
    output_channel::output_channel,
    rdp::{AutoReconnectDecision, RdpClient, RdpInputEvent as Input, RdpOutputEvent as Output},
};
use ironrdp_input::{
    Database, MouseButton, MousePosition, Operation as Op, Scancode, WheelRotations,
};
use ironrdp_pdu::rdp::{capability_sets::MajorPlatformType, client_info::PerformanceFlags};
use std::{
    io::{Read, Write},
    path::PathBuf,
    time::Duration,
};
use tokio::sync::{mpsc, oneshot};

pub struct Desktop {
    pub conn: i64,
    tx: mpsc::Sender<Value>,
    frame: Arc<Mutex<Surface>>,
    shared: Arc<Mutex<Option<PathBuf>>>,
    stop: Option<oneshot::Sender<()>>,
}
impl Drop for Desktop {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
    }
}

#[derive(Default)]
struct Surface {
    w: u16,
    h: u16,
    rgba: Vec<u8>,
    dirty: Option<[u16; 4]>,
}
impl Surface {
    fn update(&mut self, w: u16, h: u16, rect: [u16; 4], pixels: &[u32]) -> Result<()> {
        let [x, y, right, bottom] = rect;
        ensure!(
            w > 0
                && h > 0
                && x < right
                && y < bottom
                && right <= w
                && bottom <= h
                && u32::from(w) * u32::from(h) <= 16_777_216,
            "无效的远程画面尺寸"
        );
        let stride = usize::from(right - x);
        ensure!(
            pixels.len() == stride * usize::from(bottom - y),
            "远程画面数据长度异常"
        );
        if (w, h) != (self.w, self.h) {
            self.w = w;
            self.h = h;
            self.rgba = vec![0; usize::from(w) * usize::from(h) * 4];
            self.dirty = Some([0, 0, w, h]);
        }
        for (line, row) in pixels.chunks_exact(stride).enumerate() {
            let pos = ((line + usize::from(y)) * usize::from(w) + usize::from(x)) * 4;
            for (dst, pixel) in self.rgba[pos..pos + stride * 4]
                .chunks_exact_mut(4)
                .zip(row)
            {
                let [b, g, r, _] = pixel.to_le_bytes();
                dst.copy_from_slice(&[r, g, b, 255]);
            }
        }
        self.dirty = Some(match self.dirty {
            Some([l, t, r, b]) => [x.min(l), y.min(t), right.max(r), bottom.max(b)],
            None => rect,
        });
        Ok(())
    }
    fn take(&mut self) -> Vec<u8> {
        let Some([x, y, r, b]) = self.dirty.take() else {
            return vec![];
        };
        let width = usize::from(r - x) * 4;
        let mut data = Vec::with_capacity(12 + width * usize::from(b - y));
        for v in [self.w, self.h, x, y, r - x, b - y] {
            data.extend_from_slice(&v.to_le_bytes())
        }
        for row in y..b {
            let pos = (usize::from(row) * usize::from(self.w) + usize::from(x)) * 4;
            data.extend_from_slice(&self.rgba[pos..pos + width])
        }
        data
    }
}
#[tauri::command]
pub async fn rdp_frame(
    state: tauri::State<'_, Arc<Backend>>,
    session_id: String,
) -> Result<tauri::ipc::Response, String> {
    let frame = state
        .desktops
        .lock()
        .map_err(|_| "会话不可用")?
        .get(&session_id)
        .ok_or("会话已关闭")?
        .frame
        .clone();
    let data = frame.lock().map_err(|_| "画面不可用")?.take();
    Ok(tauri::ipc::Response::new(data))
}

fn rdp_host(c: &Value) -> Result<&str> {
    let host = required(c, "host")?.trim();
    let host = host.strip_prefix('[').and_then(|s| s.strip_suffix(']')).unwrap_or(host);
    ensure!(
        !host.is_empty() && (!host.contains(':') || host.parse::<std::net::Ipv6Addr>().is_ok()),
        "主机栏只填写 IP 或主机名，请在端口栏单独填写端口"
    );
    Ok(host)
}

pub fn probe(c: &Value) -> Result<Value> {
    let mut config = c.clone();
    config["host"] = json!(rdp_host(c)?);
    if c["ssh"]["enabled"] == true {
        let port = remote::forward(&config, Duration::from_secs(15))?;
        config["host"] = json!("127.0.0.1");
        config["port"] = json!(port);
    }
    let mut stream = remote::tcp(&config)?;
    stream.set_read_timeout(Some(Duration::from_secs(8)))?;
    stream.write_all(&[3, 0, 0, 19, 14, 224, 0, 0, 0, 0, 0, 1, 0, 8, 0, 3, 0, 0, 0])?;
    let mut response = [0; 11];
    stream.read_exact(&mut response)?;
    ensure!(
        response[0] == 3 && response[5] == 208,
        "未收到 RDP 协议响应"
    );
    Ok(
        json!({"success":true,"authenticated":false,"message":"RDP 服务可达。打开桌面时将验证证书和登录凭据。"}),
    )
}

fn dimensions(i: &Value) -> (u16, u16) {
    (
        (i["width"].as_u64().unwrap_or(1440).clamp(640, 4096) as u16) & !1,
        i["height"].as_u64().unwrap_or(900).clamp(480, 3072) as u16,
    )
}
fn build(c: &Value, i: &Value, event: Channel<Value>) -> Result<ironrdp_client::config::Config> {
    let host = rdp_host(c)?;
    let port: u16 = c["port"].as_u64().context("缺少端口")?.try_into()?;
    let login = required(c, "username")?;
    let password = if !text(i, "password").is_empty() {
        text(i, "password")
    } else {
        text(c, "password")
    };
    ensure!(!password.is_empty(), "需要 Windows 登录密码");
    let timeout = Duration::from_secs(i["timeout"].as_u64().unwrap_or(15).clamp(3, 120));
    let tunnel = c["ssh"]["enabled"] == true;
    let gw = text(i, "gateway").trim();
    let direct = Destination::from_parts(host, port);
    let skip_certificate = !tunnel && gw.is_empty()
        && text(i, "skipCertificateFor") == direct.to_string();
    let fingerprint = text(i, "certificate")
        .replace([':', ' '], "")
        .to_ascii_lowercase();
    ensure!(
        skip_certificate || fingerprint.is_empty()
            || (fingerprint.len() == 64 && fingerprint.bytes().all(|b| b.is_ascii_hexdigit())),
        "证书 SHA-256 指纹应包含 64 位十六进制字符"
    );
    ensure!(
        !tunnel || gw.is_empty(),
        "SSH 隧道和 RD Gateway 不能同时使用"
    );
    let destination = if tunnel {
        ensure!(
            !fingerprint.is_empty(),
            "使用 SSH 隧道时请先提供 Windows 服务器的证书 SHA-256 指纹"
        );
        Destination::from_parts("127.0.0.1", remote::forward(c, timeout)?)
    } else {
        direct
    };
    let expected = destination.to_string();
    let (w, h) = dimensions(i);
    let (domain, user) = login.split_once('\\').unwrap_or((text(i, "domain"), login));
    let mut flags = PerformanceFlags::empty();
    if i["wallpaper"] != true {
        flags |= PerformanceFlags::DISABLE_WALLPAPER
    }
    if i["animations"] != true {
        flags |= PerformanceFlags::DISABLE_MENUANIMATIONS | PerformanceFlags::DISABLE_FULLWINDOWDRAG
    }
    if i["smoothing"] != false {
        flags |= PerformanceFlags::ENABLE_FONT_SMOOTHING
    }
    let mut builder = ConfigBuilder::new()
        .with_destination(destination)
        .with_username(user)
        .with_password(password)
        .with_client_build(1)
        .with_client_dir("C:\\Windows\\System32\\mstscax.dll")
        .with_platform(MajorPlatformType::UNSPECIFIED)
        .with_client_name("Nexora")
        .with_credssp(true)
        .with_tls(i["nla"] == false)
        .with_certificate_validation(ironrdp_tls::CertificateValidation::Strict)
        .with_tcp_connect_attempt_timeout(timeout)
        .with_desktop_width(w)
        .with_desktop_height(h)
        .with_desktop_scale_factor(i["dpi"].as_u64().unwrap_or(100).clamp(100, 200) as u32)
        .with_server_pointer(true)
        .with_pointer_software_rendering(true)
        .with_performance_flags(flags)
        .with_compression(i["compression"] != false)
        .with_color_depth(if i["depth"] == 16 { 16 } else { 32 })
        .with_lossy_compression(i["lossy"] == true)
        .with_sound(i["audio"] == true)
        .with_audio_capture(i["microphone"] == true)
        .with_clipboard(if i["clipboard"] == true {
            ClipboardType::Enable
        } else {
            ClipboardType::Disable
        })
        .with_rdpdr(i["share"] == true || i["printer"] == true)
        .with_ports(false)
        .with_printers(i["printer"] == true);
    if !domain.is_empty() {
        builder = builder.with_domain(domain)
    }
    if !gw.is_empty() {
        ensure!(
            !text(i, "gatewayUser").is_empty() && !text(i, "gatewayPassword").is_empty(),
            "请输入网关账户和网关密码"
        );
        builder = builder
            .with_transport(TransportKind::Gateway {
                endpoint: gw.to_owned(),
                prefer_direct: false,
            })
            .with_gateway_username(text(i, "gatewayUser"))
            .with_gateway_password(text(i, "gatewayPassword"));
    }
    {
        builder = builder.with_certificate_validation_callback(Arc::new(move |der, name, _| {
            if skip_certificate && name.eq_ignore_ascii_case(&expected) {
                return true;
            }
            let hash = openssl::sha::sha256(der);
            let actual = hash.iter().map(|b| format!("{b:02x}")).collect::<String>();
            let accepted = name.eq_ignore_ascii_case(&expected) && actual == fingerprint;
            if !accepted {
                let _ = event.send(json!({"type":"certificate","endpoint":name,"sha256":actual}));
            }
            accepted
        }));
    }
    builder.build()
}

#[cfg(target_os = "macos")]
mod clipboard {
    use super::*;
    use ironrdp_client::rdp::RdpInputSender;
    use ironrdp_cliprdr::backend::{
        ClipboardMessage, ClipboardMessageProxy, CliprdrBackendFactory,
    };
    use ironrdp_cliprdr_native::MacClipboard;
    use std::cell::RefCell;
    thread_local! {static CLIPS:RefCell<HashMap<String,MacClipboard>>=RefCell::new(HashMap::new());}
    #[derive(Debug)]
    struct Proxy(RdpInputSender);
    impl ClipboardMessageProxy for Proxy {
        fn send_clipboard_message(&self, message: ClipboardMessage) {
            let _ = self.0.send_clipboard(message);
        }
    }
    pub struct Owner(pub tauri::AppHandle, pub String);
    impl Owner {
        pub fn attach(
            &self,
            input: RdpInputSender,
        ) -> Result<Box<dyn CliprdrBackendFactory + Send>> {
            let (tx, rx) = std::sync::mpsc::channel();
            let id = self.1.clone();
            self.0.run_on_main_thread(move || {
                let factory = MacClipboard::new(Proxy(input))
                    .map(|clip| {
                        let f = clip.backend_factory();
                        CLIPS.with(|map| map.borrow_mut().insert(id, clip));
                        f
                    })
                    .map_err(|e| e.to_string());
                let _ = tx.send(factory);
            })?;
            rx.recv_timeout(Duration::from_secs(8))?
                .map_err(anyhow::Error::msg)
        }
        pub fn poll(&self) {
            let id = self.1.clone();
            let _ = self.0.run_on_main_thread(move || {
                CLIPS.with(|clips| {
                    if let Some(clip) = clips.borrow_mut().get_mut(&id) {
                        clip.poll();
                    }
                })
            });
        }
    }
    impl Drop for Owner {
        fn drop(&mut self) {
            let id = self.1.clone();
            let _ = self.0.run_on_main_thread(move || {
                CLIPS.with(|clips| {
                    clips.borrow_mut().remove(&id);
                })
            });
        }
    }
}

fn attach_devices(client: RdpClient, path: Option<&PathBuf>, printer: bool) -> Result<RdpClient> {
    if path.is_none() && !printer {
        return Ok(client);
    }
    #[cfg(unix)]
    {
        use ironrdp_rdpdr_native::{backend::NixRdpdrBackendFactory, printer::PrintTarget};
        let root = path
            .map(|p| p.to_str().context("请选择 UTF-8 路径"))
            .transpose()?
            .unwrap_or("");
        let mut factory = NixRdpdrBackendFactory::new(root.to_owned());
        if path.is_some() {
            factory = factory.with_drive(1, "Nexora".to_owned());
        }
        if printer {
            factory = factory.with_printer("Nexora".to_owned(), PrintTarget::DefaultPrinter);
        }
        Ok(client.with_rdpdr_backend_factory(Box::new(factory)))
    }
    #[cfg(windows)]
    {
        use ironrdp_rdpdr_native::{RedirectedDrive, WindowsRdpdrBackendFactory};
        let drives = path
            .map(|p| RedirectedDrive::new(1, "Nexora", p.clone(), false))
            .transpose()?
            .into_iter()
            .collect();
        let factory =
            WindowsRdpdrBackendFactory::from_drives(drives)?.with_default_printer(printer);
        Ok(client.with_rdpdr_backend_factory(Box::new(factory)))
    }
}

fn inject(db: &mut Database, tx: &ironrdp_client::rdp::RdpInputSender, i: &Value) -> Result<()> {
    let send = |input| {
        tx.try_send(input)
            .map_err(|_| anyhow::anyhow!("远程输入队列已满或会话已关闭"))
    };
    let mut ops = Vec::new();
    for e in array(i, "events").iter().take(512) {
        let down = e["down"] == true;
        let number = |key: &str| e[key].as_u64().unwrap_or(0).min(65535) as u16;
        match text(e, "type") {
            "release" => {
                let keys = db.release_all();
                if !keys.is_empty() {
                    send(Input::FastPath(keys))?;
                }
            }
            "resize" => {
                let (width, height) = dimensions(e);
                send(Input::Resize {
                    width,
                    height,
                    scale_factor: e["dpi"].as_u64().unwrap_or(100).clamp(100, 200) as u32,
                    physical_size: None,
                })?;
            }
            "key" => {
                let key = Scancode::from_u16(number("code"));
                ops.push(if down {
                    Op::KeyPressed(key)
                } else {
                    Op::KeyReleased(key)
                });
            }
            "text" => {
                for ch in text(e, "text").chars().take(4096) {
                    ops.extend([Op::UnicodeKeyPressed(ch), Op::UnicodeKeyReleased(ch)])
                }
            }
            "move" | "button" | "wheel" => {
                ops.push(Op::MouseMove(MousePosition {
                    x: number("x"),
                    y: number("y"),
                }));
                if e["type"] == "button" {
                    if let Some(b) = MouseButton::from_web_button(number("button") as u8) {
                        ops.push(if down {
                            Op::MouseButtonPressed(b)
                        } else {
                            Op::MouseButtonReleased(b)
                        })
                    }
                } else if e["type"] == "wheel" {
                    ops.push(Op::WheelRotations(WheelRotations {
                        is_vertical: e["horizontal"] != true,
                        rotation_units: e["delta"].as_i64().unwrap_or(0).clamp(-255, 255) as i16,
                    }))
                }
            }
            _ => bail!("未知输入类型"),
        }
        // Keep the protocol's short event counts bounded, including Unicode surrogate pairs.
        for chunk in ops.chunks(6) {
            let events = db.apply(chunk.iter().cloned());
            if !events.is_empty() {
                send(Input::FastPath(events))?;
            }
        }
        ops.clear();
    }
    Ok(())
}

struct Worker {
    app: tauri::AppHandle,
    frame: Arc<Mutex<Surface>>,
    shared: Arc<Mutex<Option<PathBuf>>>,
    rx: mpsc::Receiver<Value>,
    stop: oneshot::Receiver<()>,
    event: Channel<Value>,
}
impl Worker {
    fn notify(&self, kind: &str, message: &str) -> Result<()> {
        self.event.send(json!({"type":kind,"message":message}))?;
        Ok(())
    }
    async fn run(&mut self, c: Value, i: Value) -> Result<()> {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let path = if i["share"] == true {
            self.notify("stage", "选择要提供给远端读写的目录")?;
            let selected = rfd::FileDialog::new()
                .set_title("选择远端可以读写的专用目录")
                .pick_folder()
                .context("共享已取消")?;
            ensure!(
                selected.parent().is_some() && Some(&selected) != dirs::home_dir().as_ref(),
                "请单独创建共享目录，不可共享根目录或用户主目录"
            );
            Some(selected)
        } else {
            None
        };
        if self.stop.try_recv().is_ok() {
            return Ok(());
        }
        self.notify("stage", "建立安全连接并验证 Windows 账户")?;
        let config = build(&c, &i, self.event.clone())?;
        let destination = config.destination().to_string();
        if self.stop.try_recv().is_ok() {
            return Ok(());
        }
        let (out, mut events) = output_channel(8);
        let mut client = RdpClient::new(config, out).with_desktop_updates();
        if i["reconnect"] == true && c["ssh"]["enabled"] != true {
            client = client.with_auto_reconnect(3)
        }
        client = attach_devices(client, path.as_ref(), i["printer"] == true)?;
        *lock(&self.shared)? = path;
        let input = client.input_sender();
        #[cfg(target_os = "macos")]
        let clip = if i["clipboard"] == true {
            let owner = clipboard::Owner(self.app.clone(), uuid::Uuid::new_v4().to_string());
            client = client.with_cliprdr_backend_factory(owner.attach(input.clone())?);
            Some(owner)
        } else {
            None
        };
        let mut poll = tokio::time::interval(Duration::from_millis(120));
        let mut db = Database::new();
        let deadline = tokio::time::sleep(Duration::from_secs(
            i["timeout"].as_u64().unwrap_or(15).clamp(3, 120) + 15,
        ));
        tokio::pin!(deadline);
        let mut established = false;
        let mut ended = false;
        let session = client.run();
        tokio::pin!(session);
        loop {
            tokio::select! {
            _=&mut self.stop=>{input.request_graceful_close();if !ended{let _=tokio::time::timeout(Duration::from_millis(600),&mut session).await;}break},
            _=&mut deadline,if !established=>bail!("远程桌面登录超时，请检查网络、证书和身份验证"),
            _=&mut session,if !ended=>{ended=true;},
            _=poll.tick()=>{
            #[cfg(target_os="macos")]
            if let Some(owner)=&clip{owner.poll()}
            },
            msg=self.rx.recv()=>match msg{
            Some(batch) if established=>inject(&mut db,&input,&batch)?,
            Some(_)=>(),
            None=>break,
            },
            event=events.recv()=>match event{
            Some(Output::DesktopUpdate(update))=>{
            let (pixels,w,h,r)=update.into_parts();
            lock(&self.frame)?.update(w.get(),h.get(),[r.left,r.top,r.right.saturating_add(1),r.bottom.saturating_add(1)],&pixels)?;
            }
            Some(Output::Image{buffer,width,height})=>{
            lock(&self.frame)?.update(width.get(),height.get(),[0,0,width.get(),height.get()],&buffer)?;
            }
            Some(Output::Connected)|Some(Output::AutoReconnected)=>{
            established=true;
            db=Database::new();
            self.event.send(json!({"type":"online","shared":lock(&self.shared)?.is_some()}))?;
            }
            Some(Output::LoginComplete)=>self.notify("login","Windows 已登录")?,
            Some(Output::Authentication{..})=>self.notify("stage","验证登录身份")?,
            Some(Output::NetworkCharacteristics{average_rtt_ms,..})=>self.event.send(json!({"type":"latency","ms":average_rtt_ms}))?,
            Some(Output::AutoReconnecting{attempt,maximum_attempts,response,..})=>{
            self.notify("reconnecting",&format!("正在重新连接 {attempt}/{maximum_attempts}"))?;
            let _=response.send(AutoReconnectDecision::Continue);
            }
            Some(Output::ConnectionFailure(error))=>{
                let error = anyhow::Error::new(error);
                let hint = match error.root_cause().downcast_ref::<std::io::Error>().map(|e| e.kind()) {
                    Some(std::io::ErrorKind::PermissionDenied) => "，请检查应用的网络访问权限",
                    Some(std::io::ErrorKind::ConnectionRefused) => "，目标拒绝连接，请核对端口和服务监听状态",
                    Some(std::io::ErrorKind::TimedOut) => "，连接超时，请检查网络和防火墙",
                    _ => "",
                };
                return Err(error.context(format!("远程桌面连接失败（配置目标 {destination}）{hint}")));
            }
            Some(Output::Terminated(Err(error)))=>return Err(anyhow::Error::new(error).context("会话中断")),
            Some(Output::Terminated(Ok(_)))|None=>break,
            _=>()
            }
            }
        }
        Ok(())
    }
}

pub fn dispatch(
    state: &Backend,
    cmd: &str,
    i: &Value,
    event: Option<Channel<Value>>,
) -> Result<Value> {
    let key = required(i, "sessionId")?;
    match cmd {
        "rdp_disconnect" => {
            lock(&state.desktops)?.remove(key);
            Ok(ok())
        }
        "rdp_input" => {
            let tx = lock(&state.desktops)?
                .get(key)
                .context("远程桌面已断开")?
                .tx
                .clone();
            tx.try_send(i.clone())
                .map_err(|_| anyhow::anyhow!("远程桌面正忙或已断开"))?;
            Ok(ok())
        }
        "rdp_files" => {
            let shared = lock(&state.desktops)?
                .get(key)
                .context("会话已断开")?
                .shared
                .clone();
            let root = lock(&shared)?.clone().context("请先启用文件共享")?;
            shared_files(&root, i)
        }
        "rdp_connect" => {
            let conn = id(i)?;
            let c = connections::credentials(state, conn, None)?;
            ensure!(c["engine"] == "RDP", "连接类型错误");
            if text(&c, "password").is_empty() && text(i, "password").is_empty() {
                return Ok(
                    json!({"success":false,"code":"PASSWORD","message":"请输入 Windows 账户密码"}),
                );
            }
            let app = state.app_handle.get().context("应用尚未初始化")?.clone();
            let (tx, rx) = mpsc::channel(128);
            let (cancel, stop) = oneshot::channel();
            let frame = Arc::new(Mutex::new(Surface::default()));
            let shared = Arc::new(Mutex::new(None));
            let mut worker = Worker {
                app,
                rx,
                stop,
                event: event.context("缺少远程桌面通道")?,
                frame: frame.clone(),
                shared: shared.clone(),
            };
            let mut desktops = lock(&state.desktops)?;
            let input = i.clone();
            std::thread::Builder::new()
                .name("nexora-rdp".into())
                .spawn(move || {
                    let result = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .map_err(anyhow::Error::from)
                        .and_then(|rt| {
                            tokio::task::LocalSet::new().block_on(&rt, worker.run(c, input))
                        });
                    match result {
                        Ok(()) => {
                            let _ = worker.notify("closed", "远程桌面已断开");
                        }
                        Err(e) => {
                            let _ = worker.notify("failed", &format!("{e:#}"));
                        }
                    }
                })?;
            desktops.insert(
                key.to_owned(),
                Desktop {
                    conn,
                    tx,
                    frame,
                    shared,
                    stop: Some(cancel),
                },
            );
            Ok(ok())
        }
        _ => bail!("未知远程桌面操作"),
    }
}

// The user picks the share in a native dialog. Never accept an arbitrary local
// source or destination from a remote filename.
fn shared_files(root: &std::path::Path, i: &Value) -> Result<Value> {
    let op = text(i, "op");
    match op {
        "list" => {
            let mut entries = vec![];
            for entry in root.read_dir()?.take(1000) {
                let item = entry?;
                if !item.file_type()?.is_file() {
                    continue;
                }
                let Some(name) = item.file_name().to_str().map(String::from) else {
                    continue;
                };
                entries.push(json!({"name":name,"size":item.metadata()?.len()}));
            }
            return Ok(json!({"success":true,"entries":entries}));
        }
        "reveal" => files::launch(root, false)?,
        "put" => {
            let Some(source) = rfd::FileDialog::new().pick_file() else {
                return Ok(files::cancel());
            };
            let dest = root.join(source.file_name().context("无效文件名")?);
            let mut src = std::fs::File::open(&source)?;
            ensure!(src.metadata()?.is_file(), "仅支持普通文件");
            let mut tmp = tempfile::NamedTempFile::new_in(root)?;
            std::io::copy(&mut src, &mut tmp)?;
            tmp.persist_noclobber(&dest)
                .context("无法写入共享目录，请检查是否存在同名文件")?;
        }
        "get" => {
            let name = required(i, "name")?;
            ensure!(
                !name.contains(['/', '\\', ':']) && name != "." && name != "..",
                "文件名无效"
            );
            let path = root.join(name);
            let Some(dest) = rfd::FileDialog::new().set_file_name(name).save_file() else {
                return Ok(files::cancel());
            };
            ensure!(path.symlink_metadata()?.is_file(), "只能另存普通文件");
            let mut src = std::fs::File::open(&path)?;
            let mut tmp = tempfile::NamedTempFile::new_in(dest.parent().context("无效目录")?)?;
            std::io::copy(&mut src, &mut tmp)?;
            tmp.persist(&dest)?;
            return Ok(json!({"success":true,"localPath":dest}));
        }
        _ => bail!("无效文件操作"),
    }
    Ok(ok())
}
