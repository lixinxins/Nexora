import { backend } from '@/services/backend'
import { useState } from 'react'
import { FlowArrow, Table } from '@phosphor-icons/react'
import { DatabaseFields, ToolEmpty, ToolError, ToolSearch, useToolDatabase } from './ToolControls'

export default function ErDiagramView(tools) {
  const [definitions, setDefinitions] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const db = useToolDatabase(tools, { initial: tools.initialSource, onChange: reset })

  function reset() {
    setDefinitions(null)
    setError('')
    setSearch('')
  }

  async function loadEr() {
    if (!db.ready || busy) return
    reset()
    setBusy(true)
    try {
      const id = Number(db.connectionId)
      const tables = await tools.loadTables(id, db.databaseName, db.schemaName)
      const items = await Promise.all(
        tables.map(async ({ name }) => {
          const definition = await backend.tables.getDefinition(id, db.databaseName, name, db.schemaName)
          if (!definition.success) throw Error(definition.message || '加载数据表失败')
          return { name, columns: definition.columns ?? [], foreignKeys: definition.foreignKeys ?? [] }
        })
      )
      setDefinitions(items)
    } catch (err) {
      setError(err.message || '加载数据表失败')
    } finally {
      setBusy(false)
    }
  }

  const query = search.trim().toLowerCase()
  const visible = definitions?.filter(
    (item) =>
      !query ||
      item.name.toLowerCase().includes(query) ||
      item.columns.some((column) => column.name.toLowerCase().includes(query))
  )

  return (
    <div className="nx-tool-page">
      <section className="nx-tool-panel nx-tool-toolbar">
        <DatabaseFields db={db} disabled={busy} />
        <button type="button" className="nx-tool-primary" disabled={busy || !db.ready} onClick={loadEr}>
          <FlowArrow />
          {busy ? '正在读取关系…' : '生成 ER 图'}
        </button>
      </section>
      <ToolError>{error}</ToolError>
      {!error &&
        (!definitions?.length ? (
          <ToolEmpty
            icon={FlowArrow}
            title={busy ? '正在读取关系…' : definitions ? '暂无数据表' : '查看表之间的关系'}
            hint={!definitions && !busy ? '选择数据库后生成关系图，查看字段、主键和外键' : ''}
          />
        ) : (
          <section className="nx-tool-panel nx-tool-results">
            <header>
              <strong>{db.databaseName}</strong>
              <span>共 {definitions.length} 张表</span>
              <span>{definitions.reduce((sum, item) => sum + item.foreignKeys.length, 0)} 条关系</span>
              <ToolSearch value={search} onChange={setSearch} placeholder="搜索表名或字段" />
            </header>
            {visible.length ? (
              <div className="nx-er-canvas">
                {visible.map(({ name, columns, foreignKeys }) => (
                  <article key={name}>
                    <header>
                      <Table weight="duotone" />
                      {name}
                    </header>
                    {columns.map((column) => (
                      <div key={column.name}>
                        <span>
                          {column.primaryKey
                            ? 'PK'
                            : foreignKeys.some((fk) => fk.column === column.name)
                              ? 'FK'
                              : ''}
                        </span>
                        <strong>{column.name}</strong>
                        <small>{column.typeDefinition || column.type}</small>
                      </div>
                    ))}
                    {foreignKeys.map((key) => (
                      <footer key={key.name}>
                        {key.column} → {key.referencedTable}.{key.referencedColumn}
                      </footer>
                    ))}
                  </article>
                ))}
              </div>
            ) : (
              <ToolEmpty icon={FlowArrow} title="没有匹配项" />
            )}
          </section>
        ))}
    </div>
  )
}
