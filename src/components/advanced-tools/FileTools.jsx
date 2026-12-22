import { useExportDialog } from '../ExportFileResult'
import ToolProgress from './ToolProgress'
import { useState } from 'react'
import { FolderOpen, Play, DownloadSimple } from '@phosphor-icons/react'
import { backend } from '@/services/backend'
import { useConnectionStore } from '../../stores/useConnectionStore'
import { toolName } from './catalog'
import { Check } from './fields'
import { useJob, locationOf, locationName } from './jobs'
import { JobBar } from './TaskCenter'
import { DatabaseFields, ToolSearch, ToolTable, useToolDatabase } from './ToolControls'

export default function FileTools(tools) {
  const { mode, config } = tools
  const importing = mode === 'import'
  const script = mode === 'restore' || mode === 'script'
  const writing = importing || script
  const withTable = importing || mode === 'export'
  const db = useToolDatabase(tools, { withTables: true, initial: tools.initialSource, onChange: reset })
  const [preview, setPreview] = useState(null)
  const [mapping, map] = useState({})
  const [chosen, select] = useState(config.selectedColumns || null)
  const [format, setFormat] = useState(config.format || 'csv')
  const [clear, replace] = useState(false)
  const [atomic, transaction] = useState(config.atomic ?? true)
  const [keep, continueOnError] = useState(config.keep ?? false)
  const [confirmed, agree] = useState(false)
  const [pending, wait] = useState('')
  const [search, setSearch] = useState('')
  const [rows, setRows] = useState(null)
  const { showExportResult, exportDialog } = useExportDialog(tools.active)
  const source = locationOf(db)
  if (!withTable) delete source.tableName
  const fields = db.table?.columns || []
  const selectedColumns = chosen ?? fields.map((c) => c.name)
  const job = useJob(tools, {
    source,
    format,
    selectedColumns: chosen,
    atomic,
    keep,
    ...(importing ? { mapping } : {})
  })
  const busy = job.busy || !!pending
  function reset() {
    setPreview(null)
    agree(false)
    setRows(null)
    select(null)
    replace(false)
    job.reset()
  }
  async function pick() {
    reset()
    wait(script ? '选择并预览 SQL 文件' : '选择文件并读取导入样例')
    try {
      const res = script
        ? await backend.connections.previewSqlFile(source.connectionId, source.databaseName)
        : await backend.transfer.previewImport(
            source.connectionId,
            source.databaseName,
            source.tableName,
            undefined,
            source.schemaName
          )
      if (res.canceled) return
      if (!res.success) throw Error(res.message)
      setPreview(res)
      if (script && res.automaticTransaction === false) transaction(false)
      const matches =
        config.source?.connectionId === source.connectionId &&
        config.source?.databaseName === source.databaseName &&
        config.source?.schemaName === source.schemaName &&
        config.source?.tableName === source.tableName
      const next = { ...res.initialMapping }
      if (importing && matches && config.mapping)
        for (const h of res.fileHeaders) {
          const v = config.mapping[h]
          if (v === '' || res.tableColumns.some((c) => !c.generated && c.name === v)) next[h] = v
        }
      map(next)
    } catch (e) {
      job.setError(e.message)
    } finally {
      wait('')
    }
  }
  const visible = rows?.filter((r) => r.join(' ').toLowerCase().includes(search.toLowerCase())) || []
  async function exportDictionary() {
    wait('导出数据字典')
    job.setError('')
    try {
      const content =
        ['表名', '字段', '类型', '主键', '非空', '默认值', '注释'].join('\t') +
        '\n' +
        visible.map((row) => row.map((v) => String(v ?? '').replace(/[\t\r\n]/g, ' ')).join('\t')).join('\n')
      const r = await backend.saveTextFile({ defaultFileName: db.databaseName + '-数据字典.tsv', content })
      showExportResult(r)
      if (!r.success && !r.canceled) job.setError(r.message)
    } catch (e) {
      job.setError(e.message)
    } finally {
      wait('')
    }
  }
  async function run() {
    if (writing && (!confirmed || !preview)) return
    const request = { ...source }
    if (writing) {
      Object.assign(request, {
        fileVersion: preview.fileVersion,
        filePath: preview.filePath,
        columnMapping: mapping,
        clearTarget: clear,
        inTransaction: atomic,
        continueOnError: keep
      })
    } else if (mode === 'backup') Object.assign(request, { includeData: true, format: 'full' })
    else if (mode === 'export') Object.assign(request, { format, selectedColumns, includeHeader: true })
    await job.submit(mode, { request, source, acknowledged: confirmed }, async (res) => {
      agree(false)
      if (mode === 'export' || mode === 'backup') showExportResult(res)
      if (writing) {
        setPreview(null)
        await useConnectionStore.getState().actions.refreshDatabase(source.connectionId, source.databaseName)
      }
      if (res.success && mode === 'dictionary')
        setRows(
          res.source.tables.flatMap((t) =>
            t.columns.map((c) => [
              t.tableName,
              c.name,
              c.typeDefinition,
              c.primaryKey ? '是' : '否',
              c.notNull ? '是' : '否',
              c.defaultValue,
              c.comment
            ])
          )
        )
    })
  }
  const ready = db.ready && (!withTable || (!!db.table && !db.loadingFields))
  return (
    <div className="wb-page">
      <header className="wb-line">
        <h2>{toolName(mode)}</h2>
        <span>{locationName(db)}</span>
        {db.environment === 'production' && <strong data-tone="danger">生产环境</strong>}
        <div className="wb-end" />
        {writing && (
          <button disabled={busy || !ready} onClick={pick}>
            <FolderOpen />
            选择并预览文件
          </button>
        )}
        <button
          className={writing ? 'wb-danger' : 'wb-primary'}
          onClick={run}
          disabled={
            busy ||
            !ready ||
            (writing && (!preview || !confirmed)) ||
            (mode === 'export' && !selectedColumns.length)
          }
        >
          <Play />
          {
            {
              import: '确认导入',
              restore: '执行恢复',
              script: '执行脚本',
              dictionary: '读取字典',
              backup: '保存 SQL 备份',
              export: '导出文件'
            }[mode]
          }
        </button>
      </header>
      <ToolProgress job={job} pending={pending} db={db} />
      <section className="wb-panel wb-dbs">
        <div className="wb-line">
          <DatabaseFields db={db} disabled={busy} withTable={withTable} />
        </div>
      </section>
      {mode === 'backup' && (
        <div className="wb-panel wb-stack">
          <strong>表结构与数据的逻辑备份</strong>
          <p>
            将所选数据库或模式中的表结构与数据导出到 SQL
            文件。用户、权限、函数、视图和触发器不包含在内。请在数据稳定时备份，并在空库试恢复。
          </p>
        </div>
      )}
      {mode === 'export' && (
        <div className="wb-panel wb-stack">
          <div className="wb-line">
            {['csv', 'xlsx', 'json', 'markdown'].map((f) => (
              <button key={f} aria-pressed={format === f} onClick={() => setFormat(f)}>
                {f.toUpperCase()}
              </button>
            ))}
            <button className="wb-end" onClick={() => select(null)}>
              全选
            </button>
            <button onClick={() => select([])}>全不选</button>
          </div>
          <div className="wb-line">
            {fields.map((c) => (
              <Check
                key={c.name}
                value={selectedColumns.includes(c.name)}
                set={(v) =>
                  select(v ? [...selectedColumns, c.name] : selectedColumns.filter((k) => k !== c.name))
                }
              >
                {c.name}
              </Check>
            ))}
          </div>
        </div>
      )}
      {script && (
        <div className="wb-panel wb-stack">
          {preview?.automaticTransaction === false && (
            <strong data-tone="danger">
              此脚本无法保证整批回滚，已关闭自动事务。执行失败时，之前的语句可能已经提交。
            </strong>
          )}
          <strong>仅执行可信 SQL 文件。脚本可指定其他库，MySQL 的 DDL 可能隐式提交。</strong>
          <div className="wb-line">
            <Check
              disabled={preview?.automaticTransaction === false}
              value={atomic}
              set={(v) => {
                transaction(v)
                agree(false)
              }}
            >
              事务执行
            </Check>
            <Check
              value={keep}
              set={(v) => {
                continueOnError(v)
                agree(false)
              }}
            >
              遇错继续
            </Check>
          </div>
          {preview && (
            <>
              <span>
                {preview.fileName} ·{' '}
                {preview.statementCount == null ? '大文件分段预览' : preview.statementCount + ' 条语句'}{' '}
                {preview.isTruncated ? ' · 仅预览前 50000 个字符' : ''}
              </span>
              <pre className="wb-plan">{preview.sqlPreview}</pre>
            </>
          )}
        </div>
      )}
      {importing && (
        <div className="wb-panel wb-stack">
          <strong>支持 CSV、XLS、XLSX、XLSB，首行作为字段名，预览最多 50 行。</strong>
          {preview && (
            <>
              <span>{preview.fileName}</span>
              <div className="wb-scroll wb-plan">
                <table>
                  <thead>
                    <tr>
                      {preview.fileHeaders.map((h) => (
                        <th key={h}>
                          {h}
                          <br />
                          <select
                            disabled={busy}
                            value={mapping[h] || ''}
                            onChange={(e) => {
                              map({ ...mapping, [h]: e.target.value })
                              agree(false)
                            }}
                          >
                            <option value="">忽略</option>
                            {preview.tableColumns
                              .filter((c) => !c.generated)
                              .map((c) => (
                                <option key={c.name}>{c.name}</option>
                              ))}
                          </select>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {preview.previewRows.map((r, n) => (
                      <tr key={n}>
                        {preview.fileHeaders.map((h) => (
                          <td key={h}>{r[h]}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Check
                value={clear}
                set={(v) => {
                  replace(v)
                  agree(false)
                }}
              >
                导入前清空目标表
              </Check>
            </>
          )}
        </div>
      )}
      {writing && preview && (
        <Check value={confirmed} set={agree}>
          确认{clear ? '清空并' : ''}写入 {locationName(db)}
        </Check>
      )}
      {rows && (
        <>
          <div className="wb-line">
            <ToolSearch value={search} onChange={setSearch} placeholder="搜索表、字段或注释" />
            {visible.length} 个字段
            <button disabled={busy} onClick={exportDictionary}>
              <DownloadSimple />
              导出字典
            </button>
          </div>
          <div className="wb-panel wb-fill">
            <ToolTable
              key={search}
              rows={visible}
              headers={
                <tr>
                  {['表名', '字段', '类型', '主键', '非空', '默认值', '注释'].map((n) => (
                    <th key={n}>{n}</th>
                  ))}
                </tr>
              }
              renderRow={(r) => (
                <tr key={JSON.stringify(r.slice(0, 2))}>
                  {r.map((v, n) => (
                    <td key={n}>{v}</td>
                  ))}
                </tr>
              )}
            />
          </div>
        </>
      )}
      {exportDialog}
      <JobBar job={job} />
    </div>
  )
}
