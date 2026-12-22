import { usePreference } from '../stores/usePreferences'
import { useState } from 'react'
import {
  ArrowsClockwise,
  Database,
  Desktop,
  TerminalWindow,
  CaretDown,
  CaretRight,
  CircleNotch,
  Copy,
  PencilSimple,
  WarningCircle,
  X
} from '@phosphor-icons/react'
import { useSidebarStore } from '../stores/useSidebarStore'
import { useDialogStore } from '../stores/useDialogStore'
import { useToast } from '../contexts/ToastContext'
import DatabaseNode from './DatabaseNode'
import { getEngineBrandColor } from './EngineIcons'
import AnimatedCollapse from './sidebar/AnimatedCollapse'
import SearchHighlight from './sidebar/SearchHighlight'
import EnvironmentBadge from './sidebar/EnvironmentBadge'
import { isRemote } from '../utils/workspace-sections'
import { remoteAddress } from './sidebar/connection-groups'

const sessionStates = {
  online: { label: '已连接', className: 'online' },
  offline: { label: '未连接', className: 'offline' },
  connecting: { label: '连接中', className: 'pending' },
  failed: { label: '连接失败', className: 'error' }
}

function connectionStatus(connection, sessionStatus, isToggling, error) {
  if (sessionStatus) return sessionStatus
  if (isToggling) return 'connecting'
  if (error) return 'failed'
  return !isRemote(connection) && connection.connected ? 'online' : 'offline'
}

function summarizeConnectionError(error) {
  const lower = error.toLowerCase()
  if (
    lower.includes('access denied') ||
    lower.includes('authentication') ||
    lower.includes('password') ||
    error.includes('密码') ||
    error.includes('认证')
  ) {
    return '认证失败'
  }
  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('etimedout') ||
    error.includes('超时')
  ) {
    return '连接超时'
  }
  if (lower.includes('econnrefused') || error.includes('拒绝')) {
    return '拒绝连接'
  }
  if (lower.includes('enotfound') || lower.includes('getaddrinfo') || error.includes('解析')) {
    return '主机不可达'
  }
  return '连接失败'
}
export default function SidebarConnectionRow({
  connection,
  selected,
  expanded,
  isToggling,
  isTargetDragOver,
  latency,
  error,
  sessionStatus,
  sort,
  treeConfig,
  onFocusConnection,
  onCancelConnectionClick,
  onConnectionClick,
  onConnectionDoubleClick,
  onOpenOrToggleConnection,
  onReorderConnections,
  onSetDragOverTargetId,
  onSetEnvironmentFilter
}) {
  const showSystem = usePreference('systemDatabases')
  const sidebarActions = useSidebarStore((s) => s.actions)
  const dialogActions = useDialogStore((s) => s.actions)
  const { showToast } = useToast()
  const [errorPopoverPos, setErrorPopoverPos] = useState(null)
  const remote = isRemote(connection)
  const status = connectionStatus(connection, sessionStatus, isToggling, error)
  const { label: statusLabel, className: stateClass } = sessionStates[status]
  const stateIndicator = (
    <span className={`connection-state ${stateClass}`} title={error || statusLabel} aria-hidden="true">
      {status === 'connecting' && <CircleNotch />}
    </span>
  )
  const address = remote ? remoteAddress(connection) : ''

  const databaseInfo = remote
    ? ''
    : [
        connection.engine,
        status === 'online' ? connection.databases.length + ' 个数据库' : statusLabel,
        status === 'online' && latency != null ? latency + ' ms' : ''
      ]
        .filter(Boolean)
        .join(' · ')
  const brandColor = getEngineBrandColor(connection.engine, connection.color)
  const shortErrorLabel = error ? summarizeConnectionError(error) : ''
  const openErrorPopover = (e) => {
    e.stopPropagation()
    onCancelConnectionClick()
    const rect = e.currentTarget.getBoundingClientRect()
    setErrorPopoverPos({
      x: Math.min(rect.left, window.innerWidth - 340),
      y: Math.min(rect.bottom + 6, window.innerHeight - 240)
    })
  }
  return (
    <div className={`connection-group${remote ? ' ssh' : ''}`}>
      <div className="connection-row-container">
        <button
          type="button"
          data-connection-id={connection.id}
          data-sidebar-nav
          draggable={sort === 'manual'}
          onDragStart={(e) => {
            e.dataTransfer.setData('application/x-nexora-connection', String(connection.id))
            e.dataTransfer.effectAllowed = 'move'
          }}
          onDragOver={(e) => {
            if (sort !== 'manual' || !e.dataTransfer.types.includes('application/x-nexora-connection')) return
            e.preventDefault()
            onSetDragOverTargetId(connection.id)
          }}
          onDragLeave={() => onSetDragOverTargetId(null)}
          onDrop={async (e) => {
            e.preventDefault()
            const sourceId = Number(e.dataTransfer.getData('application/x-nexora-connection'))
            if (sourceId && sourceId !== connection.id) {
              await onReorderConnections(sourceId, connection.id)
            }
            onSetDragOverTargetId(null)
          }}
          className={`connection-item${selected ? ' selected' : ''}${remote ? ' ssh' : ''}${isTargetDragOver ? ' drag-over' : ''}${error ? ' failed' : ''}${isToggling ? ' connecting' : ''}`}
          style={
            isTargetDragOver
              ? { borderTop: '2px solid var(--primary)', background: 'var(--bg-hover)' }
              : undefined
          }
          aria-expanded={remote ? undefined : expanded}
          aria-busy={status === 'connecting'}
          aria-current={remote && selected ? 'true' : undefined}
          onFocus={() => onFocusConnection(connection)}
          aria-disabled={isToggling}
          aria-label={`${connection.name}，${statusLabel}`}
          onKeyDown={(event) => {
            if (event.key === ' ') {
              event.preventDefault()
              onFocusConnection(connection)
            }
            if (event.key === 'ArrowRight') {
              event.preventDefault()
              if (!remote && !expanded) void onOpenOrToggleConnection(connection, true)
            }
            if (event.key === 'ArrowLeft') {
              event.preventDefault()
              sidebarActions.setExpandedConnections((items) => {
                const next = new Set(items)
                next.delete(connection.id)
                return next
              })
            }
          }}
          onClick={(e) => {
            if (isToggling) return
            if (e.detail < 2) onConnectionClick(connection)
          }}
          onDoubleClick={() => void onConnectionDoubleClick(connection)}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            onCancelConnectionClick()
            onFocusConnection(connection)
            sidebarActions.setContextMenu({
              kind: 'connection',
              x: e.clientX,
              y: e.clientY,
              connection
            })
          }}
        >
          {!remote && (
            <span
              className="connection-caret"
              title={expanded ? '收起连接' : '展开连接'}
              onClick={(event) => {
                event.stopPropagation()
                if (event.detail > 1 || isToggling) return
                onCancelConnectionClick()
                onFocusConnection(connection)
                void onOpenOrToggleConnection(connection)
              }}
              onDoubleClick={(event) => event.stopPropagation()}
            >
              {isToggling ? (
                <CircleNotch className="database-load-spinner" />
              ) : expanded ? (
                <CaretDown />
              ) : (
                <CaretRight />
              )}
            </span>
          )}
          <span
            className={`database-icon${remote ? ' ssh' : ''}`}
            title={statusLabel}
            style={{ '--connection-color': brandColor }}
          >
            {remote ? connection.engine === 'RDP' ? <Desktop /> : <TerminalWindow /> : <Database />}
            {stateIndicator}
          </span>
          <span className="connection-copy">
            <strong>
              <span className="sidebar-selectable-name" title={connection.name}>
                <SearchHighlight text={connection.name} />
              </span>
              <EnvironmentBadge
                environment={connection.environment}
                onFilter={onSetEnvironmentFilter}
                localized
              />
              {!isToggling && error && (
                <span
                  className="connection-error-badge"
                  role="button"
                  tabIndex={0}
                  title={`点击查看错误详情：${error}`}
                  onClick={openErrorPopover}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      openErrorPopover(event)
                    }
                  }}
                >
                  <WarningCircle size={11} weight="fill" />
                  {shortErrorLabel}
                </span>
              )}
            </strong>
            <small title={remote ? address : [connection.host, databaseInfo].filter(Boolean).join(' · ')}>
              {remote ? <SearchHighlight text={address} /> : databaseInfo}
            </small>
          </span>
        </button>
      </div>

      {/* 结构化错误详情 Popover */}
      {error && errorPopoverPos && (
        <div
          className="connection-error-popover-backdrop"
          onClick={(e) => {
            e.stopPropagation()
            setErrorPopoverPos(null)
          }}
        >
          <div
            className="connection-error-popover"
            style={{ left: errorPopoverPos.x, top: errorPopoverPos.y }}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="connection-error-popover-header">
              <span className="error-popover-title">
                <WarningCircle size={15} weight="fill" />
                <strong>{shortErrorLabel}</strong>
              </span>
              <button
                type="button"
                className="error-popover-close"
                onClick={() => setErrorPopoverPos(null)}
                aria-label="关闭错误详情"
              >
                <X size={13} />
              </button>
            </header>
            <div className="connection-error-popover-meta">
              <span>{connection.name}</span>
              <small>
                {connection.engine} · {connection.host || '本地文件'}
                {connection.port ? `:${connection.port}` : ''}
              </small>
            </div>
            <pre className="connection-error-popover-code">{error}</pre>
            <footer className="connection-error-popover-actions">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(error)
                  showToast('success', '完整错误信息已复制')
                }}
              >
                <Copy size={13} />
                复制错误
              </button>
              <button
                type="button"
                onClick={() => {
                  setErrorPopoverPos(null)
                  dialogActions.setEditingConnection(connection)
                  dialogActions.setShowConnectionDialog(true)
                }}
              >
                <PencilSimple size={13} />
                编辑连接
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setErrorPopoverPos(null)
                  void onOpenOrToggleConnection(connection, true)
                }}
              >
                <ArrowsClockwise size={13} />
                重新测试
              </button>
            </footer>
          </div>
        </div>
      )}

      {!remote && (
        <AnimatedCollapse open={expanded && !!treeConfig}>
          {treeConfig && (
            <div
              className={`database-tree engine-${connection.engine.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
            >
              {connection.databases
                .filter(
                  (db) =>
                    showSystem ||
                    !/^(mysql|information_schema|performance_schema|sys|template[01]|master|model|msdb|tempdb)$/i.test(
                      db.name
                    )
                )
                .map((db) => (
                  <DatabaseNode
                    key={`${connection.id}:${db.name}`}
                    connection={connection}
                    database={db}
                    databaseKey={`${connection.id}:${db.name}`}
                    treeConfig={treeConfig}
                  />
                ))}
            </div>
          )}
        </AnimatedCollapse>
      )}
    </div>
  )
}
