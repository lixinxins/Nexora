import { getPreference } from '../../stores/usePreferences'
import './rdp.css'

export const sizes = [
  'auto',
  '1280x720',
  '1366x768',
  '1600x900',
  '1920x1080',
  '2560x1440',
  '3840x2160',
  'custom'
]
export function settings(id) {
  let saved
  try {
    saved = JSON.parse(localStorage.getItem('nx.rdp.' + id))
  } catch {}
  return {
    resolution: getPreference('rdpResolution'),
    zoom: getPreference('rdpScale'),
    clipboard: getPreference('rdpClipboard'),
    fullscreen: getPreference('rdpFullscreen'),
    depth: 32,
    dpi: 100,
    width: 1600,
    height: 900,
    fit: true,
    fps: 30,
    compression: true,
    smoothing: true,
    nla: true,
    timeout: 20,
    domain: '',
    gateway: '',
    gatewayUser: '',
    certificate: '',
    skipCertificateFor: '',
    ...saved
  }
}
export function storeSettings(id, options) {
  const { password, gatewayPassword, ...safe } = options
  localStorage.setItem('nx.rdp.' + id, JSON.stringify(safe))
}
export function dimensions(el, options) {
  let { resolution, width, height } = options
  if (resolution === 'auto') {
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    width = Math.round((el.clientWidth || 1024) * ratio)
    height = Math.round((el.clientHeight || 720) * ratio)
  } else if (resolution !== 'custom') [width, height] = resolution.split('x').map(Number)
  return {
    width: Math.min(4096, Math.max(640, width)) & ~1,
    height: Math.min(3072, Math.max(480, height)),
    dpi: options.dpi
  }
}
export function directEndpoint(connection, options) {
  const host = connection.host?.trim()
  if (!host || !connection.port || connection.ssh?.enabled || options.gateway.trim()) return ''
  const name = host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host
  return name + ':' + connection.port
}
export function Options({ tab, value, set, connection }) {
  const endpoint = directEndpoint(connection, value)
  const skip = !!endpoint && value.skipCertificateFor === endpoint
  const change = (k, v) => set((s) => ({ ...s, [k]: v }))
  function field(k, label, list, props = {}) {
    return (
      <label key={k}>
        {label}
        {list ? (
          <select
            value={value[k]}
            onChange={(e) => change(k, typeof list[0] === 'number' ? +e.target.value : e.target.value)}
          >
            {list.map((v) => (
              <option key={v} value={v}>
                {v === 'auto' ? '自适应窗口' : v === 'custom' ? '自定义' : String(v).replace('x', ' × ')}
              </option>
            ))}
          </select>
        ) : (
          <input
            {...props}
            value={value[k]}
            onChange={(e) => change(k, props.type === 'number' ? Number(e.target.value) : e.target.value)}
          />
        )}
      </label>
    )
  }
  function toggle(k, label) {
    return (
      <label key={k} className="rd-check">
        <input type="checkbox" checked={!!value[k]} onChange={(e) => change(k, e.target.checked)} />
        {label}
      </label>
    )
  }
  return (
    <div className="rd-settings">
      {tab === 'display' && (
        <>
          {field('resolution', '桌面分辨率', sizes)}
          {field('dpi', 'Windows 显示比例 (%)', [100, 125, 150, 175, 200])}
          {value.resolution === 'custom' && (
            <>
              {field('width', '宽度', null, { type: 'number', min: 640, max: 4096 })}
              {field('height', '高度', null, { type: 'number', min: 480, max: 3072 })}
            </>
          )}
          {toggle('fit', '画面适应窗口')}
          {toggle('fullscreen', '连接时全屏')}
          {!value.fit && field('zoom', '本地缩放 (%)', [75, 100, 125, 150, 175, 200])}
        </>
      )}
      {tab === 'resources' && (
        <>
          {toggle('clipboard', '共享剪贴板')}
          {toggle('share', '文件交换目录')}
          {toggle('audio', '播放远程声音')}
          {toggle('microphone', '共享麦克风')}
          {toggle('printer', '共享默认打印机')}
          <p>仅为可信主机启用共享。每次连接可选择专用文件夹，远端可以读取、修改和删除其中的内容。</p>
        </>
      )}
      {tab === 'performance' && (
        <>
          {field('fps', '画面刷新上限 (FPS)', [15, 24, 30, 45, 60])}
          {field('depth', '色彩深度 (位)', [16, 32])}
          {toggle('compression', '传输压缩')}
          {toggle('lossy', '允许降低色彩精度')}
          {toggle('smoothing', '字体平滑')}
          {toggle('wallpaper', '桌面背景')}
          {toggle('animations', '菜单动画和拖动效果')}
        </>
      )}
      {tab === 'advanced' && (
        <>
          {field('domain', 'Windows 域（可选）')}
          {field('timeout', '连接超时（秒）', null, { type: 'number', min: 3, max: 120 })}
          {toggle('nla', '强制网络级身份验证 NLA')}
          {toggle('reconnect', '网络中断后自动重连')}
          {field('gateway', 'RD Gateway（可选）', null, { placeholder: 'gateway.example.com:443' })}
          {value.gateway && field('gatewayUser', '网关用户名')}
          {endpoint && (
            <label className="rd-check rd-wide">
              <input type="checkbox" checked={skip}
                onChange={(e) => change('skipCertificateFor', e.target.checked ? endpoint : '')} />
              跳过服务器证书验证
            </label>
          )}
          {skip ? (
            <p>仅对 {endpoint} 生效。连接仍加密，但无法确认服务器身份，请仅在可信网络中使用。</p>
          ) : (
            <>
              <div className="rd-wide">{field('certificate', '不受信任证书的 SHA-256 指纹（可选）')}</div>
              <p>默认校验证书链和主机名。自签名证书请向管理员核对指纹。SSH 隧道需要指纹。</p>
            </>
          )}
        </>
      )}
    </div>
  )
}
