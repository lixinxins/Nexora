import { useId, useState } from 'react'
import { CaretDown, Eye, EyeSlash, FolderOpen } from '@phosphor-icons/react'
import { DatabaseConnectionIcon } from './EngineIcons'

const engineGroups = [
  ['关系型数据库 (SQL)', ['MySQL', 'PostgreSQL', 'MariaDB', 'SQL Server', 'Oracle', 'SQLite', 'TiDB']],
  ['国产数据库', ['达梦', '人大金仓']],
  ['分析型 / NoSQL 数据库', ['ClickHouse', 'DuckDB', 'Redis', 'MongoDB', 'Elasticsearch']]
]

export function Choice({ label, icon, value, onChange, children }) {
  return (
    <label className="nc-field">
      <span>{label}</span>
      <span className="nc-choice">
        {icon && <span className="nc-prefix">{icon}</span>}
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          {children}
        </select>
        <CaretDown aria-hidden="true" />
      </span>
    </label>
  )
}

export function EngineChoice({ engine, onChange }) {
  return (
    <Choice
      label="数据库类型"
      icon={<DatabaseConnectionIcon engine={engine} />}
      value={engine}
      onChange={onChange}
    >
      {engineGroups.map(([label, engines]) => (
        <optgroup key={label} label={label}>
          {engines.map((item) => {
            const planned = item === 'Oracle' || item === 'Elasticsearch'
            return (
              <option key={item} value={item} disabled={planned}>
                {item}
                {planned ? '（规划中，暂不支持）' : ''}
              </option>
            )
          })}
        </optgroup>
      ))}
    </Choice>
  )
}

export function PasswordField({ label = '密码', value, placeholder, onChange }) {
  const [visible, setVisible] = useState(false)
  const id = useId()
  return (
    <div className="nc-field">
      <label htmlFor={id}>{label}</label>
      <div className="nc-secret">
        <input
          id={id}
          autoComplete="new-password"
          type={visible ? 'text' : 'password'}
          spellCheck={false}
          value={value ?? ''}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          aria-label="显示或隐藏密码"
          aria-pressed={visible}
          onClick={() => setVisible((v) => !v)}
        >
          {visible ? <EyeSlash /> : <Eye />}
        </button>
      </div>
    </div>
  )
}

export function FileField({ label, value, placeholder, onPick, onChange }) {
  const id = useId()
  return (
    <div className="nc-field">
      <label htmlFor={id}>{label}</label>
      <div className="nc-path">
        <input
          id={id}
          value={value ?? ''}
          title={value}
          spellCheck={false}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
        <button type="button" onClick={onPick}>
          <FolderOpen />
          选择文件
        </button>
      </div>
    </div>
  )
}

export function AddressFields({ value, onChange, hostLabel = '主机 / IP', placeholder = 'localhost' }) {
  return (
    <div className="nc-grid nc-address">
      <label className="nc-field">
        <span>{hostLabel}</span>
        <input
          value={value.host ?? ''}
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => onChange('host', e.target.value)}
          placeholder={placeholder}
        />
      </label>
      <label className="nc-field">
        <span>端口</span>
        <input
          type="number"
          min={1}
          max={65535}
          value={value.port ?? ''}
          onChange={(e) => onChange('port', e.target.value === '' ? '' : Number(e.target.value))}
        />
      </label>
    </div>
  )
}

export function SshFields({ ssh, editing, onChange, onPick, tunnel = false }) {
  const keyAuth = ssh.authType === 'privateKey'
  return (
    <>
      <AddressFields
        value={ssh}
        onChange={onChange}
        hostLabel={tunnel ? 'SSH 主机' : '主机 / IP'}
        placeholder="server.example.com"
      />
      <div className="nc-grid">
        <label className="nc-field">
          <span>用户名</span>
          <input
            value={ssh.username ?? ''}
            onChange={(e) => onChange('username', e.target.value)}
            placeholder="root"
            autoCapitalize="off"
          />
        </label>
        <Choice label="认证方式" value={ssh.authType ?? 'password'} onChange={(v) => onChange('authType', v)}>
          <option value="password">密码认证</option>
          <option value="privateKey">私钥文件</option>
        </Choice>
      </div>
      {keyAuth && (
        <FileField
          label="私钥文件"
          placeholder="选择私钥文件 (.pem, .key, .ppk)"
          value={ssh.privateKeyPath}
          onPick={() => onPick('sshPrivateKey', 'privateKeyPath')}
          onChange={(v) => onChange('privateKeyPath', v)}
        />
      )}
      <PasswordField
        key={keyAuth ? 'passphrase' : 'password'}
        label={keyAuth ? '私钥密码（可选）' : 'SSH 登录密码'}
        value={keyAuth ? ssh.passphrase : ssh.password}
        onChange={(v) => onChange(keyAuth ? 'passphrase' : 'password', v)}
        placeholder={
          keyAuth
            ? editing
              ? '留空表示保留原私钥密码'
              : '若私钥设置了 Passphrase 请输入'
            : editing
              ? '留空表示保留原密码'
              : '请输入 SSH 服务器登录密码'
        }
      />
    </>
  )
}

export function DefaultDatabase({ value, options, onChange }) {
  const id = useId()
  return (
    <div className="nc-field">
      <label htmlFor={id}>默认数据库</label>
      <div className="nc-db">
        <input
          id={id}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          placeholder="可选，测试连接后可选择"
          autoComplete="off"
          spellCheck={false}
        />
        {options.length > 0 && (
          <span className="nc-db-picker">
            <CaretDown aria-hidden="true" />
            <select
              aria-label="选择已发现的数据库"
              title="选择已发现的数据库"
              value={options.includes(value) ? value : ''}
              onChange={(e) => onChange(e.target.value)}
            >
              <option value="">不指定数据库</option>
              {options.map((name) => (
                <option translate="no" key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </span>
        )}
      </div>
    </div>
  )
}

export function SecuritySection({ title, description, enabled, onChange, children }) {
  return (
    <section className="nc-section">
      <div className="nc-switch-row">
        <div>
          <h3>{title}</h3>
          <p>{description}</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-label={title}
          aria-checked={enabled}
          onClick={() => onChange(!enabled)}
        >
          <span />
        </button>
      </div>
      <fieldset className="nc-security-fields" disabled={!enabled}>
        {children}
      </fieldset>
    </section>
  )
}
