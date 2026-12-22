import { Options, settings, storeSettings } from './rdp/options'
import { backend, isMock } from '@/services/backend'
import { useEffect, useRef, useState } from 'react'
import {
  Database,
  Desktop,
  Folder,
  Info,
  Plug,
  Plus,
  ShieldCheck,
  SlidersHorizontal,
  TerminalWindow,
  X
} from '@phosphor-icons/react'
import { useDialogFocus } from '../hooks/useDialogRequest'
import { useConfirmDialog } from './ConfirmDialog'
import {
  AddressFields,
  Choice,
  DefaultDatabase,
  EngineChoice,
  FileField,
  PasswordField,
  SecuritySection,
  SshFields
} from './ConnectionFields'
import '../styles/components/connection-form.css'

const initialConnection = {
  name: '',
  engine: 'MySQL',
  host: 'localhost',
  port: 3306,
  username: 'root',
  password: '',
  defaultDatabase: '',
  savePassword: false,
  groupId: null,
  ssh: {
    enabled: false,
    host: '',
    port: 22,
    username: '',
    authType: 'password',
    password: '',
    privateKeyPath: '',
    passphrase: ''
  },
  ssl: { enabled: false, rejectUnauthorized: true, caPath: '', certPath: '', keyPath: '' }
}
const initialSshConnection = {
  name: '',
  engine: 'SSH',
  host: '',
  port: 22,
  username: 'root',
  password: '',
  defaultDatabase: '',
  savePassword: false,
  groupId: null,
  ssh: {
    enabled: true,
    host: '',
    port: 22,
    username: 'root',
    authType: 'password',
    password: '',
    privateKeyPath: '',
    passphrase: ''
  }
}
const initialRdpConnection = {
  ...initialConnection,
  name: '',
  engine: 'RDP',
  host: '',
  port: 3389,
  username: 'Administrator',
  password: '',
  defaultDatabase: '',
  savePassword: false,
  groupId: null
}
const engineDefaults = {
  MySQL: { host: 'localhost', port: 3306, username: 'root', defaultDatabase: '' },
  MariaDB: { host: 'localhost', port: 3306, username: 'root', defaultDatabase: '' },
  PostgreSQL: { host: 'localhost', port: 5432, username: 'postgres', defaultDatabase: 'postgres' },
  SQLite: { host: '', port: 0, username: '', defaultDatabase: '' },
  'SQL Server': { host: 'localhost', port: 1433, username: 'sa', defaultDatabase: 'master' },
  TiDB: { host: 'localhost', port: 4000, username: 'root', defaultDatabase: 'test' },
  ClickHouse: { host: 'localhost', port: 8123, username: 'default', defaultDatabase: 'default' },
  MongoDB: { host: 'localhost', port: 27017, username: 'admin', defaultDatabase: 'admin' },
  Redis: { host: 'localhost', port: 6379, username: '', defaultDatabase: '0' },
  DuckDB: { host: '', port: 0, username: '', defaultDatabase: '' },
  达梦: { host: 'localhost', port: 5236, username: 'SYSDBA', defaultDatabase: '' },
  人大金仓: { host: 'localhost', port: 54321, username: 'SYSTEM', defaultDatabase: 'security' },
  SSH: { host: '', port: 22, username: 'root', defaultDatabase: '' },
  RDP: { host: '', port: 3389, username: 'Administrator', defaultDatabase: '' }
}
const commonDatabaseSuggestions = {
  MySQL: ['information_schema', 'mysql', 'performance_schema', 'sys'],
  MariaDB: ['information_schema', 'mysql', 'performance_schema', 'test'],
  PostgreSQL: ['postgres', 'template1'],
  'SQL Server': ['master', 'tempdb', 'model', 'msdb'],
  TiDB: ['test', 'information_schema', 'mysql'],
  ClickHouse: ['default', 'system'],
  MongoDB: ['admin', 'local', 'config'],
  Redis: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15'],
  达梦: ['SYSDBA', 'MAIN'],
  人大金仓: ['security', 'test', 'template1']
}

const dbTabs = [
  { id: 'general', label: '常规', icon: SlidersHorizontal },
  { id: 'ssh', label: 'SSH 隧道', icon: TerminalWindow },
  { id: 'ssl', label: 'SSL/TLS', icon: ShieldCheck }
]
const certFields = [
  ['CA 证书', 'sslCa', 'caPath'],
  ['客户端证书', 'sslCert', 'certPath'],
  ['客户端私钥', 'sslKey', 'keyPath']
]
const isLocalFile = (engine) => engine === 'SQLite' || engine === 'DuckDB'

function makeConnection(category, defaults, source) {
  const base =
    category === 'ssh' ? initialSshConnection : category === 'rdp' ? initialRdpConnection : initialConnection
  if (!source) return { ...base, groupId: defaults?.groupId ?? null }
  const { engine, name, host, port, username, defaultDatabase, groupId, color } = source
  const ssh = { ...initialConnection.ssh, ...source.ssh, password: '', passphrase: '' }
  if (category === 'ssh') Object.assign(ssh, { enabled: true, host, port, username })
  return {
    ...base,
    engine,
    name,
    host,
    port,
    username,
    defaultDatabase,
    groupId: groupId ?? null,
    savePassword: !!source.savePassword,
    color,
    ssh,
    ssl: { ...initialConnection.ssl, ...source.ssl }
  }
}

export default function ConnectionDialog({ defaults, editingConnection, onClose, onSaved }) {
  const editing = Boolean(editingConnection)
  const category = editing
    ? editingConnection.engine === 'SSH'
      ? 'ssh'
      : editingConnection.engine === 'RDP'
        ? 'rdp'
        : 'database'
    : (defaults?.category ?? 'database')
  const sshClient = category === 'ssh'
  const rdp = category === 'rdp'
  const database = !sshClient && !rdp
  const [connection, setConnection] = useState(() => makeConnection(category, defaults, editingConnection))
  const [tab, setTab] = useState('general')
  const [groups, setGroups] = useState([])
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [error, setError] = useState('')
  const { confirm: showTestResult, confirmDialog: testResultDialog } = useConfirmDialog()
  const nameRef = useRef(null)
  const bodyRef = useRef(null)
  const busy = testing || saving || selecting
  const file = isLocalFile(connection.engine)
  const [desktop, setDesktop] = useState(() => settings(editingConnection?.id))
  const tabs = rdp
    ? [
        dbTabs[0],
        { id: 'display', label: '显示', icon: Desktop },
        { id: 'resources', label: '本地资源', icon: Folder },
        { id: 'performance', label: '性能', icon: SlidersHorizontal },
        { id: 'advanced', label: '高级', icon: ShieldCheck },
        dbTabs[1]
      ]
    : dbTabs
  const showTabs = rdp || (database && !file)
  const [discovered, setDiscovered] = useState(() => editingConnection?.databases?.map((db) => db.name) ?? [])
  const candidates = [...new Set([...discovered, ...(commonDatabaseSuggestions[connection.engine] ?? [])])]
  const Icon = sshClient ? TerminalWindow : rdp ? Desktop : Database
  const title = sshClient
    ? editing
      ? '编辑 SSH 客户端连接'
      : '新建 SSH 客户端连接'
    : rdp
      ? editing
        ? '编辑 Windows 远程桌面连接'
        : '新建 Windows 远程桌面连接'
      : editing
        ? '编辑数据库连接'
        : '新建数据库连接'
  function close() {
    if (!testResultDialog && !saving && !selecting) onClose()
  }
  useDialogFocus(nameRef, close)

  useEffect(() => {
    let cancelled = false
    backend.connections
      .listGroups()
      .then((items) => {
        if (!cancelled) setGroups(items.filter((item) => item.category === (database ? 'database' : 'ssh')))
      })
      .catch(() => {
        if (!cancelled) setError('加载分组失败')
      })
    return () => {
      cancelled = true
    }
  }, [database])
  useEffect(() => {
    bodyRef.current.scrollTop = 0
  }, [tab])

  function changeTab(next) {
    setTab(next)
    setError('')
  }
  function tabKey(event, index) {
    const target = {
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1
    }[event.key]
    if (target == null) return
    event.preventDefault()
    changeTab(tabs[target].id)
    event.currentTarget.parentElement.children[target].focus()
  }
  function changeEngine(engine) {
    const local = isLocalFile(engine)
    setConnection((current) => ({
      ...current,
      engine,
      ...engineDefaults[engine],
      savePassword: false,
      ssh: { ...current.ssh, enabled: !local && current.ssh.enabled },
      ssl: { ...current.ssl, enabled: !local && current.ssl.enabled }
    }))
    setDiscovered(
      engine === editingConnection?.engine ? (editingConnection.databases?.map((db) => db.name) ?? []) : []
    )
    setError('')
  }
  function update(key, value) {
    setConnection((current) => ({ ...current, [key]: value }))
    setError('')
  }
  function updateSsh(key, value) {
    // 独立终端和数据库隧道共用认证字段；只有独立终端同步外层连接参数。
    const root = sshClient && ['host', 'port', 'username', 'password'].includes(key) ? { [key]: value } : {}
    setConnection((current) => ({ ...current, ...root, ssh: { ...current.ssh, [key]: value } }))
    setError('')
  }
  function updateSsl(key, value) {
    setConnection((current) => ({ ...current, ssl: { ...current.ssl, [key]: value } }))
    setError('')
  }
  async function pickFile(kind, key) {
    if (busy) return
    setSelecting(true)
    setError('')
    try {
      if (kind === 'database') {
        const path = await backend.connections.selectSqliteFile(connection.engine)
        if (path) update('host', path)
      } else {
        const path = await backend.connections.selectSecurityFile(kind)
        if (path) (kind === 'sshPrivateKey' ? updateSsh : updateSsl)(key, path)
      }
    } catch (err) {
      setError(err.message || '无法打开文件选择窗口')
    } finally {
      setSelecting(false)
    }
  }
  function validate(save) {
    if (save && !connection.name.trim()) {
      setTab('general')
      setError('请输入连接名称')
      requestAnimationFrame(() => nameRef.current?.focus())
      return false
    }
    if (rdp && (!connection.username.trim() || !connection.host.trim())) {
      setTab('general')
      setError('请输入 Windows 主机和用户名')
      return false
    }
    if (rdp && connection.ssh.enabled && (!desktop.certificate.trim() || desktop.gateway)) {
      setTab('advanced')
      setError('SSH 隧道需要 Windows 证书指纹，且不能与 RD Gateway 同时启用')
      return false
    }
    const validPort = (port) => Number.isInteger(port) && port > 0 && port <= 65535
    const invalid =
      !file && !validPort(connection.port)
        ? 'general'
        : showTabs && connection.ssh.enabled && !validPort(connection.ssh.port)
          ? 'ssh'
          : null
    if (invalid) {
      setTab(invalid)
      setError('端口必须在 1 至 65535 之间')
      requestAnimationFrame(() =>
        bodyRef.current?.querySelector('[data-panel="' + invalid + '"] input[type="number"]')?.focus()
      )
      return false
    }
    return true
  }
  async function testConnection(event) {
    if (busy || testResultDialog || !validate(false)) return
    const trigger = event.currentTarget
    const label = [connection.engine, connection.name.trim()].filter(Boolean).join(' · ')
    let result
    setTesting(true)
    setError('')
    try {
      result = editing
        ? await backend.connections.testUpdate({ ...connection, id: editingConnection.id })
        : await backend.connections.test(connection)
      if (result.success && showTabs && Array.isArray(result.databases)) {
        const names = result.databases.map((db) => (typeof db === 'string' ? db : db?.name)).filter(Boolean)
        setDiscovered((current) => [...new Set([...current, ...names])])
      }
    } catch (err) {
      result = { success: false, message: err.message || String(err) }
    } finally {
      setTesting(false)
    }
    await showTestResult({
      informational: true,
      status: result.authenticated === false ? 'info' : result.success ? 'success' : 'error',
      title:
        result.authenticated === false
          ? '网络正常，尚未验证身份'
          : result.success
            ? '连接测试成功'
            : '连接测试失败',
      message: result.message || (result.success ? '连接成功' : '请检查连接配置后重试'),
      detail: <span translate="no">{label}</span>,
      confirmLabel: result.success ? '返回表单' : '返回修改'
    })
    requestAnimationFrame(() => {
      if (trigger.isConnected) trigger.focus({ preventScroll: true })
    })
  }
  async function saveConnection(event) {
    event.preventDefault()
    if (busy || testResultDialog || !validate(true)) return
    setSaving(true)
    setError('')
    try {
      const data = {
        ...connection,
        name: connection.name.trim(),
        savePassword: !isMock && !file && connection.savePassword
      }
      const result = editing
        ? await backend.connections.update({ ...data, id: editingConnection.id })
        : await backend.connections.create(data)
      if (result.success && rdp) storeSettings(editingConnection?.id ?? result.connectionId, desktop)
      if (result.success) onSaved(result.connectionId)
      else setError(result.message || '保存连接失败')
    } catch (err) {
      setError(err.message || '保存连接失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div
        className="dialog-backdrop nc-backdrop"
        inert={!!testResultDialog}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) close()
        }}
      >
        <form
          className="nx-connect"
          role="dialog"
          aria-modal="true"
          aria-labelledby="nc-title"
          noValidate
          onSubmit={saveConnection}
        >
          <header className="nc-header">
            <span className="nc-icon">
              <Icon />
              {!editing && <Plus weight="bold" />}
            </span>
            <h2 id="nc-title">{title}</h2>
            {isMock && <span className="nc-simulated">模拟模式</span>}
            <button type="button" onClick={close} disabled={saving || selecting} aria-label="关闭">
              <X />
            </button>
          </header>
          {showTabs && (
            <div className={rdp ? 'nc-tabs rd-tabs' : 'nc-tabs'} role="tablist" aria-label="连接设置">
              {tabs.map(({ id, label, icon: TabIcon }, index) => (
                <button
                  type="button"
                  role="tab"
                  key={id}
                  id={'nc-tab-' + id}
                  aria-selected={tab === id}
                  aria-controls={'nc-panel-' + id}
                  tabIndex={tab === id ? 0 : -1}
                  onKeyDown={(e) => tabKey(e, index)}
                  onClick={() => changeTab(id)}
                >
                  <TabIcon />
                  {label}
                  {id !== 'general' && connection[id]?.enabled && <i title="已启用" />}
                </button>
              ))}
            </div>
          )}
          <div className="nc-body" ref={bodyRef}>
            <fieldset
              className="nc-panel"
              data-panel="general"
              id="nc-panel-general"
              hidden={tab !== 'general'}
              role={showTabs ? 'tabpanel' : undefined}
              aria-labelledby={showTabs ? 'nc-tab-general' : undefined}
              disabled={busy || tab !== 'general'}
            >
              <section className="nc-section">
                <h3>基本信息</h3>
                <div className={database ? 'nc-grid nc-identity' : 'nc-grid'}>
                  {database && <EngineChoice engine={connection.engine} onChange={changeEngine} />}
                  <label className="nc-field">
                    <span>
                      <span>连接名称</span> <b aria-hidden="true">*</b>
                    </span>
                    <input
                      ref={nameRef}
                      value={connection.name}
                      required
                      autoComplete="off"
                      onChange={(e) => update('name', e.target.value)}
                      placeholder={
                        database
                          ? '例如：本地 ' + connection.engine
                          : sshClient
                            ? '例如：阿里云生产 Linux 服务器'
                            : '例如：生产 Windows 服务器'
                      }
                    />
                  </label>
                  <Choice
                    label="连接分组"
                    value={connection.groupId ?? ''}
                    icon={<Folder />}
                    onChange={(v) => update('groupId', v ? Number(v) : null)}
                  >
                    <option value="">未分组</option>
                    {groups.map((group) => (
                      <option key={group.id} value={group.id} translate="no">
                        {group.name}
                      </option>
                    ))}
                  </Choice>
                </div>
              </section>
              <section className="nc-section">
                <h3>连接参数</h3>
                {file ? (
                  <FileField
                    label="数据库文件路径"
                    value={connection.host}
                    placeholder={'请选择 ' + connection.engine + ' 数据库文件'}
                    onChange={(v) => update('host', v)}
                    onPick={() => pickFile('database')}
                  />
                ) : sshClient ? (
                  <SshFields ssh={connection.ssh} editing={editing} onChange={updateSsh} onPick={pickFile} />
                ) : (
                  <>
                    <AddressFields
                      value={connection}
                      onChange={update}
                      placeholder={rdp ? 'win.example.com' : 'localhost'}
                    />
                    <div className="nc-grid">
                      <label className="nc-field">
                        <span>用户名</span>
                        <input
                          autoCapitalize="off"
                          spellCheck={false}
                          value={connection.username ?? ''}
                          onChange={(e) => update('username', e.target.value)}
                        />
                      </label>
                      <PasswordField
                        label={rdp ? '登录密码' : '密码'}
                        value={connection.password}
                        onChange={(v) => update('password', v)}
                        placeholder={
                          editingConnection?.savePassword
                            ? '留空表示保留原密码'
                            : rdp
                              ? '请输入 Windows 账户登录密码'
                              : '请输入数据库密码'
                        }
                      />
                    </div>
                    {rdp && !isMock && (
                      <p className="nc-hint">
                        直接在 Nexora 内打开远程桌面。未保存密码时，连接时可在标签页中输入。
                      </p>
                    )}
                    {database && (
                      <DefaultDatabase
                        value={connection.defaultDatabase}
                        options={candidates}
                        onChange={(v) => update('defaultDatabase', v)}
                      />
                    )}
                  </>
                )}
                {!isMock && !file && (
                  <label className="nc-hint">
                    <input
                      type="checkbox"
                      checked={connection.savePassword}
                      onChange={(e) => update('savePassword', e.target.checked)}
                    />
                    将密码保存到系统凭据库
                  </label>
                )}
              </section>
            </fieldset>
            {rdp && !['general', 'ssh'].includes(tab) && (
              <fieldset
                className="nc-panel"
                role="tabpanel"
                id={'nc-panel-' + tab}
                aria-labelledby={'nc-tab-' + tab}
                disabled={busy}
              >
                <Options connection={connection} tab={tab} value={desktop} set={setDesktop} />
              </fieldset>
            )}
            {showTabs && (
              <>
                <fieldset
                  className="nc-panel"
                  data-panel="ssh"
                  role="tabpanel"
                  id="nc-panel-ssh"
                  aria-labelledby="nc-tab-ssh"
                  hidden={tab !== 'ssh'}
                  disabled={busy || tab !== 'ssh'}
                >
                  <SecuritySection
                    title="启用 SSH 隧道"
                    description="通过远程 SSH 服务器建立加密隧道"
                    enabled={connection.ssh.enabled}
                    onChange={(value) => updateSsh('enabled', value)}
                  >
                    <SshFields
                      ssh={connection.ssh}
                      editing={editing}
                      onChange={updateSsh}
                      onPick={pickFile}
                      tunnel
                    />
                  </SecuritySection>
                </fieldset>
                <fieldset
                  className="nc-panel"
                  data-panel="ssl"
                  role="tabpanel"
                  id="nc-panel-ssl"
                  aria-labelledby="nc-tab-ssl"
                  hidden={tab !== 'ssl'}
                  disabled={busy || tab !== 'ssl'}
                >
                  <SecuritySection
                    title="启用 SSL/TLS"
                    description="配置数据库连接的证书和密钥"
                    enabled={connection.ssl.enabled}
                    onChange={(value) => updateSsl('enabled', value)}
                  >
                    {certFields.map(([label, kind, key]) => (
                      <FileField
                        key={key}
                        label={label}
                        value={connection.ssl[key]}
                        placeholder="可选"
                        onChange={(v) => updateSsl(key, v)}
                        onPick={() => pickFile(kind, key)}
                      />
                    ))}
                    <label className="nc-check">
                      <input
                        type="checkbox"
                        checked={connection.ssl.rejectUnauthorized === false}
                        onChange={(e) => updateSsl('rejectUnauthorized', !e.target.checked)}
                      />
                      <span>跳过服务器证书验证（仅开发环境）</span>
                    </label>
                  </SecuritySection>
                </fieldset>
              </>
            )}
            {isMock && (
              <p className="nc-hint">
                <Info />
                模拟模式下，请勿输入真实凭据
              </p>
            )}
          </div>
          {error && (
            <p className="nc-error" role="alert">
              {error}
            </p>
          )}
          <footer className="nc-footer">
            <button type="button" className="nc-test" onClick={testConnection} disabled={busy}>
              <Plug />
              {testing ? '正在测试…' : '测试连接'}
            </button>
            <button type="button" disabled={saving || selecting} onClick={close}>
              取消
            </button>
            <button type="submit" className="nc-save" disabled={busy}>
              {saving ? '正在保存…' : editing ? '保存修改' : '保存连接'}
            </button>
          </footer>
        </form>
      </div>
      {testResultDialog}
    </>
  )
}
