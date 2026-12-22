import { useRef } from 'react'
import { Database, Desktop, TerminalWindow, X } from '@phosphor-icons/react'
import { useDialogFocus } from '../hooks/useDialogRequest'
import { isRemote } from '../utils/workspace-sections'
import '../styles/components/sidebar-info.css'

const environments = { production: '生产环境', staging: '测试环境', development: '开发环境' }

function detailRows(connection, database) {
  if (database) {
    return [
      ['所属连接', connection.name],
      ['数据库类型', connection.engine],
      ['字符集', database.charset],
      ['排序规则', database.collation],
      ['数据大小（字节）', database.dataBytes]
    ]
  }

  const { engine, host, port, username, defaultDatabase, groupName, environment, ssh, ssl } = connection
  const file = engine === 'SQLite' || engine === 'DuckDB'
  const rows = [['连接类型', engine]]
  if (file) rows.push(['数据库文件', host])
  else rows.push(['主机地址', host], ['端口', port], ['用户名', username])
  if (!isRemote(connection)) rows.push(['默认数据库', defaultDatabase])
  rows.push(['所属分组', groupName || '未分组', !groupName], ['环境', environments[environment] || '未设置', true])
  if (!isRemote(connection)) {
    if (!file || ssh?.enabled) {
      rows.push([
        'SSH 隧道',
        ssh?.enabled
          ? (ssh.username ? ssh.username + '@' : '') + ssh.host + (ssh.port ? ':' + ssh.port : '')
          : '未启用',
        !ssh?.enabled
      ])
    }
    if (!file || ssl?.enabled) rows.push(['SSL', ssl?.enabled ? '已启用' : '未启用', true])
  }
  return rows
}

export default function SidebarInfoDialog({ connection, database, onClose }) {
  const closeButton = useRef(null)
  useDialogFocus(closeButton, onClose)
  const Icon = connection.engine === 'SSH' ? TerminalWindow : connection.engine === 'RDP' ? Desktop : Database
  const name = database?.name ?? connection.name
  const connected = connection.connected ?? connection.open
  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        className="sidebar-info-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sidebar-info-title sidebar-info-name"
        tabIndex={-1}
      >
        <header className="dialog-header">
          <span className="dialog-icon">
            <Icon weight="duotone" aria-hidden="true" />
          </span>
          <div>
            <p id="sidebar-info-title">{database ? '查看数据库' : '查看连接'}</p>
            <h2 id="sidebar-info-name" translate="no" title={name}>
              {name}
            </h2>
          </div>
          {!database && (
            <span className="sidebar-info-status" data-connected={!!connected}>
              {connected ? '已连接' : '未连接'}
            </span>
          )}
          <button type="button" className="dialog-close" onClick={onClose} aria-label="关闭">
            <X />
          </button>
        </header>
        <dl>
          {detailRows(connection, database).map(([label, value, localized]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd translate={localized ? undefined : 'no'}>
                {value == null || value === '' ? <span className="sidebar-info-empty">—</span> : String(value)}
              </dd>
            </div>
          ))}
        </dl>
        <footer className="dialog-footer">
          <button ref={closeButton} type="button" className="cancel-button" onClick={onClose}>
            关闭
          </button>
        </footer>
      </section>
    </div>
  )
}
