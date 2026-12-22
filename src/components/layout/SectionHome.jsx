import { lazy, Suspense } from 'react'
import { ArrowRight, Database, Desktop, FileText, FolderOpen, Plus, TerminalWindow } from '@phosphor-icons/react'
import { useDocTabsStore, useTerminalTabsStore, useDialogStore } from '../../stores'
import { isRemote } from '../../utils/workspace-sections'
import DocumentIcon from '../doc/DocumentIcon'

// 文档库依赖 Markdown 处理器，按需加载，避免进入首屏主包
const DocumentLibrary = lazy(() => import('../doc/DocumentLibrary'))

export default function SectionHome({ section, connections, onQuery }) {
  const hydrated = useDocTabsStore((s) => s.hydrated)
  const documents = useDocTabsStore((s) => s.documents)
  const reopen = useDocTabsStore((s) => s.reopenDoc)
  const openRemote = useTerminalTabsStore((s) => s.openSshTerminal)
  const sessions = useTerminalTabsStore((s) => s.sshTerminalTabs)
  const actions = useDialogStore((s) => s.actions)
  if(section==='doc')return (
    <Suspense fallback={null}>
      <DocumentLibrary/>
    </Suspense>
  )
  if (section === 'database') {
    return (
      <section className="nx-database-empty">
        <Database aria-hidden="true" />
        <h1>数据库</h1>
        <p>从左侧选择连接或数据表，或新建查询。</p>
        <div>
          <button type="button" onClick={onQuery}>
            <Plus />
            新建查询
          </button>
          <button type="button" onClick={() => actions.newConnection('database')}>
            新建数据库连接
          </button>
        </div>
      </section>
    )
  }
  const remote = section === 'ssh'
  const items = remote ? connections.filter(isRemote) : [...documents].sort((a, b) => b.updatedAt - a.updatedAt)
  return (
    <section className="nx-section-home">
      <div>
        <header>
          {remote ? <TerminalWindow /> : <FileText />}
          <h1>{remote ? '远程连接' : '文档'}</h1>
          {remote ? (
            <>
              <button onClick={() => actions.newConnection('ssh')} className="nx-primary">
                <Plus />
                新建 SSH
              </button>
              <button onClick={() => actions.newConnection('rdp')}>
                <Desktop />
                新建远程桌面
              </button>
            </>
          ) : (
            <button onClick={() => actions.setDocumentPicker(true)} className="nx-primary">
              <FolderOpen />
              打开或新建文档
            </button>
          )}
        </header>
        <h2>{remote ? '已保存的连接' : '最近使用'}</h2>
        <div className="nx-resource-list">
          {!items.length && <p>{remote ? '还没有远程连接' : hydrated ? '还没有文档' : '文档加载中…'}</p>}
          {items.map((item) => {
            const count = remote ? sessions.filter((tab) => tab.connection.id === item.id).length : 0
            return (
              <button key={item.id} onClick={() => (remote ? openRemote(item, 'open') : reopen(item.id))}>
                {remote ? (
                  item.engine === 'SSH' ? (
                    <TerminalWindow />
                  ) : (
                    <Desktop />
                  )
                ) : (
                  <DocumentIcon kind={item.kind} />
                )}
                <strong>{remote ? item.name : item.title}</strong>
                <span>
                  {remote
                    ? item.engine + ' · ' + item.host + (item.port ? ':' + item.port : '')
                    : item.kind || 'Markdown'}
                </span>
                <small>
                  {remote ? (count ? count + ' 个会话' : '打开') : new Date(item.updatedAt).toLocaleDateString()}
                </small>
                <ArrowRight />
              </button>
            )
          })}
        </div>
      </div>
    </section>
  )
}
