import { tableNameError } from '@/shared/table-name'
import { affectedTableTabs, syncChangedTables } from '../stores/tabs/tableChanges'
import { backend } from '@/services/backend'
import { quoteIdentifier, isMysqlFamily, tableReference, quoteSqlString } from '@/shared/engine-capabilities'
import { useConnectionStore } from '../stores/useConnectionStore'
import {
  useTabStore,
  useDialogStore,
  useQueryTabsStore,
  useTableDesignerTabsStore,
  useTableDataTabsStore
} from '../stores'
import { useDocTabsStore } from '../stores/tabs/useDocTabs'
import { useConfirmDialog } from '../components/ConfirmDialog'
export function useTableOperations() {
  const { confirm, confirmDialog } = useConfirmDialog()
  const connActions = useConnectionStore((s) => s.actions)
  const addQueryTab = useQueryTabsStore((s) => s.addQueryTab)
  const updateTableDialog = useTableDesignerTabsStore((s) => s.updateTableDialog)
  const dialogActions = useDialogStore((s) => s.actions)
  const renameTableDialog = useDialogStore((s) => s.renameTableDialog)
  const renameTableName = useDialogStore((s) => s.renameTableName)
  const renamingTable = useDialogStore((s) => s.renamingTable)
  const handleDeleteTable = async (connection, database, table) => {
    if (affectedTableTabs(connection.id, database.name, [table]).dirty) {
      window.alert('该表有未保存的修改，请先保存或取消修改。')
      return
    }
    const confirmed = await confirm({
      title: '永久删除数据表',
      message: `确定要删除数据表"${table.name}"吗？`,
      detail: `数据库"${database.name}"中的表结构和全部数据都会被永久删除，此操作无法撤销。`,
      confirmLabel: '永久删除'
    })
    if (!confirmed) return
    const result = await backend.tables.delete(connection.id, database.name, table.name, table.schemaName)
    if (!result.success) window.alert(result.message)
    if (result.success) {
      syncChangedTables(connection.id, database.name, [table], 'delete')
      await connActions.refreshDatabase(connection.id, database.name)
    }
  }
  const handleTruncateTable = async (connection, database, table) => {
    if (affectedTableTabs(connection.id, database.name, [table]).dirty) {
      window.alert('该表有未保存的修改，请先保存或取消修改。')
      return
    }
    const confirmed = await confirm({
      title: '清空数据表',
      message: `确定要清空数据表"${table.name}"吗？`,
      detail: '表结构会保留，但表中的全部记录都会被永久删除，此操作无法撤销。',
      confirmLabel: '确认清空'
    })
    if (!confirmed) return
    const result = await backend.tables.truncate(connection.id, database.name, table.name, table.schemaName)
    if (!result.success) window.alert(result.message)
    if (result.success) {
      syncChangedTables(connection.id, database.name, [table], 'truncate')
      await connActions.refreshDatabase(connection.id, database.name)
    }
  }
  const handleCopyTable = (connection, database, table, includeData) => {
    dialogActions.setCopyTableDialog({ connection, database, table, includeData })
  }
  const handleRenameTable = async (renameTableInTabs) => {
    if (!renameTableDialog || renamingTable) return
    const target = renameTableDialog
    if (affectedTableTabs(target.connection.id, target.database.name, [target.table]).dirty) {
      dialogActions.setRenameTableError('请先保存或撤销该表的结构和数据修改')
      return
    }
    const newTableName = renameTableName
    const problem = tableNameError(target.connection.engine, newTableName)
    if (problem) {
      dialogActions.setRenameTableError(problem)
      return
    }
    const { connection, database, table } = renameTableDialog
    dialogActions.setRenamingTable(true)
    dialogActions.setRenameTableError('')
    const result = await backend.tables.rename({
      connectionId: connection.id,
      databaseName: database.name,
      currentTableName: table.name,
      schemaName: table.schemaName,
      newTableName
    })
    dialogActions.setRenamingTable(false)
    if (!result.success) {
      dialogActions.setRenameTableError(result.message)
      return
    }
    renameTableInTabs(table.name, newTableName, connection.id, database.name, table.schemaName)
    dialogActions.setRenameTableDialog(null)
    await connActions.refreshDatabase(connection.id, database.name)
  }
  const handleTableSaved = async (id, tableName) => {
    const tab = useTableDesignerTabsStore.getState().tableDialogs.find((t) => t.id === id)
    if (!tab) return
    const schemaName = tab.table?.schemaName ?? tab.schemaName
    const connectionId = tab.connection.id
    const databaseName = tab.database.name
    if (tab.table && tab.table.name !== tableName) {
      useTabStore.getState().renameTableInTabs(tab.table.name, tableName, connectionId, databaseName, schemaName)
    }
    updateTableDialog(id, { ...tab.table, name: tableName, schemaName })
    await connActions.refreshDatabase(connectionId, databaseName)
    const db = useConnectionStore
      .getState()
      .connections.find((c) => c.id === connectionId)
      ?.databases.find((item) => item.name === databaseName)
    const refreshed = db?.tables?.find((t) => t.name === tableName && t.schemaName === schemaName)
    if (refreshed) {
      updateTableDialog(id, refreshed)
      useTableDataTabsStore.setState((state) => ({
        tableDataTabs: state.tableDataTabs.map((t) =>
          t.connection.id === connectionId &&
          t.database.name === databaseName &&
          t.table.name === tableName &&
          t.table.schemaName === schemaName &&
          !state.dirtyDataTabIds.has(t.id)
            ? { ...t, table: refreshed, database: db }
            : t
        )
      }))
    }
    syncChangedTables(connectionId, databaseName, [{ name: tableName, schemaName }], 'refresh')
  }
  const handleConnectionSaved = async () => {
    dialogActions.setShowConnectionDialog(false)
    dialogActions.setEditingConnection(null)
    await connActions.loadConnections()
  }
  const handleDatabaseSaved = async () => {
    dialogActions.setDatabaseDialog(null)
    await connActions.loadConnections()
  }
  const handleImportTable = async (connection, database, table) => {
    const res = await backend.tables.previewImport(
      connection.id,
      database.name,
      table.name,
      undefined,
      table.schemaName
    )
    if (res.canceled) return
    if (!res.success) {
      window.alert(res.message || '数据文件解析失败')
      return
    }
    dialogActions.setImportPreviewData(res)
  }
  const handleExportTable = (connection, database, table) => {
    dialogActions.setExportDataDialog({ connection, database, table })
  }
  const handleGenerateSql = (connection, database, table, sqlKind, schemaName) => {
    const q = (identifier) => quoteIdentifier(connection.engine, identifier)
    const qualifiedTable = tableReference(
      connection.engine,
      database.name,
      table.name,
      schemaName || table.schemaName,
      connection.username
    )
    const columns = table.columns ?? []
    const firstColName = columns[0]?.name || 'id'
    let initialSql = ''
    let title = ''
    if (sqlKind === 'select') {
      if (connection.engine === 'MongoDB' || connection.engine === 'Redis') {
        const command = connection.engine === 'Redis' ? ['TYPE', table.name] : { find: table.name, limit: 100 }
        addQueryTab({ connectionId: connection.id, connectionName: connection.name, databaseName: database.name,
          title: '查询 · ' + table.name, initialSql: JSON.stringify(command), autoRun: false })
        return
      } else if (connection.engine === 'SQL Server') {
        initialSql = `SELECT TOP 100 *\nFROM ${qualifiedTable};`
      } else if (['Oracle', '达梦'].includes(connection.engine)) {
        initialSql = `SELECT *\nFROM ${qualifiedTable}\nWHERE ROWNUM <= 100;`
      } else {
        initialSql = `SELECT *\nFROM ${qualifiedTable}\nLIMIT 100;`
      }
      title = `SELECT · ${table.name}`
    } else if (sqlKind === 'insert') {
      const colList = columns.length ? columns.map((col) => q(col.name)).join(', ') : 'column1, column2'
      const valList = columns.length ? columns.map(() => `'...'`).join(', ') : "'val1', 'val2'"
      initialSql = `INSERT INTO ${qualifiedTable} (${colList})\nVALUES (${valList});`
      title = `INSERT · ${table.name}`
    } else if (sqlKind === 'update') {
      const setList = columns.length
        ? columns.map((col) => `${q(col.name)} = '...'`).join(',\n  ')
        : `${q('column')} = 'val'`
      initialSql = `UPDATE ${qualifiedTable}\nSET ${setList}\nWHERE ${q(firstColName)} = '...';`
      title = `UPDATE · ${table.name}`
    } else if (sqlKind === 'delete') {
      initialSql = `DELETE FROM ${qualifiedTable}\nWHERE ${q(firstColName)} = '...';`
      title = `DELETE · ${table.name}`
    } else if (sqlKind === 'ddl') {
      if (!isMysqlFamily(connection.engine)) {
        initialSql = `-- 查看表 ${table.name} 定义\nSELECT column_name, data_type, is_nullable\nFROM information_schema.columns\nWHERE table_name = ${quoteSqlString(connection.engine, table.name)};`
      } else {
        initialSql = `-- 查看数据表 ${table.name} 结构 DDL\nSHOW CREATE TABLE ${q(table.name)};`
      }
      title = `DDL · ${table.name}`
    }
    addQueryTab({
      connectionId: connection.id,
      connectionName: connection.name,
      databaseName: database.name,
      title,
      initialSql,
      autoRun: false
    })
  }
  const handleShowTableInfo = (connection, database, table) => {
    dialogActions.openTableInfoDialog(connection, database, table)
  }
  const handleCopySqlStatement = async (connection, database, table, type) => {
    const q = (identifier) => quoteIdentifier(connection.engine, identifier)
    const target = tableReference(
      connection.engine,
      database.name,
      table.name,
      table.schemaName,
      connection.username
    )
    const columns = table.columns ?? []
    let sql = ''
    if (type === 'select') {
      sql = `SELECT ${columns.length ? columns.map((col) => q(col.name)).join(', ') : '*'} FROM ${target};`
    } else {
      const colList = columns.length ? columns.map((col) => q(col.name)).join(', ') : 'col1, col2'
      const valList = columns.length ? columns.map(() => `'...'`).join(', ') : "'val1', 'val2'"
      sql = `INSERT INTO ${target} (${colList}) VALUES (${valList});`
    }
    await navigator.clipboard.writeText(sql)
  }
  const handleExportDataDictionary = async (connection, database) => {
    let md = `# 数据库数据字典 - ${database.name}\n\n`
    md += `> **生成时间**: ${new Date().toLocaleString('zh-CN')}\n`
    md += `> **数据库引擎**: ${connection.engine}\n`
    md += `> **连接名称**: ${connection.name}\n`
    md += `> **包含数据表**: ${database.tables.length} 张\n\n`
    md += `---\n\n`
    if (!database.tables.length) {
      md += `*当前数据库暂无数据表定义。*\n`
    } else {
      for (let index = 0; index < database.tables.length; index++) {
        const table = database.tables[index]
        let cols = []
        try {
          const defRes = await backend.tables.getDefinition(
            connection.id,
            database.name,
            table.name,
            table.schemaName
          )
          if (defRes.success && defRes.columns) {
            cols = defRes.columns
          }
        } catch {
          // ignore
        }
        md += `### ${index + 1}. 数据表：${table.name}\n\n`
        if (table.comment) md += `> **表说明**: ${table.comment}\n\n`
        md += `| 序号 | 字段名称 | 数据类型 | 允许 NULL | 主键 | 默认值 | 字段说明 / 备注 |\n`
        md += `| :--- | :--- | :--- | :--- | :--- | :--- | :--- |\n`
        if (!cols.length) {
          md += `| - | *无字段定义* | - | - | - | - | - |\n`
        } else {
          cols.forEach((col, cIdx) => {
            const typeStr = col.typeDefinition || col.type || 'VARCHAR'
            const nullStr = col.notNull ? '否' : '是'
            const pkStr = col.primaryKey ? '`YES`' : '-'
            const defaultStr =
              col.defaultValue !== undefined && col.defaultValue !== null ? `\`${col.defaultValue}\`` : '-'
            const commentStr = col.comment || (col.autoIncrement ? 'AUTO_INCREMENT' : '-')
            md += `| ${cIdx + 1} | \`${col.name}\` | \`${typeStr}\` | ${nullStr} | ${pkStr} | ${defaultStr} | ${commentStr} |\n`
          })
        }
        md += `\n`
        if (table.indexes?.length) {
          md += `**索引列表**: ${table.indexes.map((i) => `\`${i}\``).join(', ')}\n\n`
        }
        md += `---\n\n`
      }
    }
    useDocTabsStore.getState().openDocTab({
      connectionName: connection.name,
      databaseName: database.name,
      links:[{id:connection.id,db:database.name}],
      title: `数据字典 · ${database.name}`,
      content: md
    })
  }
  return {
    confirmDialog,
    handleDeleteTable,
    handleTruncateTable,
    handleCopyTable,
    handleRenameTable,
    handleTableSaved,
    handleConnectionSaved,
    handleDatabaseSaved,
    handleImportTable,
    handleExportTable,
    handleGenerateSql,
    handleShowTableInfo,
    handleCopySqlStatement,
    handleExportDataDictionary
  }
}
