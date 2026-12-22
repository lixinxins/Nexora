import { getPreference } from '../../stores/usePreferences'
import { useEffect, useRef, useState } from 'react'
import { backend } from '@/services/backend'

export function useDataTransfer({ source, target, single, clearTarget, loadTables, onBusyChange }) {
  const { connectionId: sourceConnectionId, databaseName: sourceDatabaseName } = source
  const { connectionId: targetConnectionId, databaseName: targetDatabaseName } = target
  const sourceTableName = single ? source.tableName : ''
  const effectiveTargetTable = single ? target.tableName || sourceTableName : ''
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [plan, setPlan] = useState(null)
  const [progress, setProgress] = useState(null)
  const [failure, setFailure] = useState(null)
  const [cancelling, setCancelling] = useState(false)
  const activeTask = useRef(null)
  const cancelRef = useRef(false)
  const decisionRef = useRef(null)
  // 把传输中状态告知外层，卸载前复位
  useEffect(() => {
    onBusyChange?.(busy)
    return () => onBusyChange?.(false)
  }, [busy, onBusyChange])
  const sameDatabase = Boolean(
    sourceConnectionId &&
    sourceDatabaseName &&
    sourceConnectionId === targetConnectionId &&
    sourceDatabaseName === targetDatabaseName && source.schemaName === target.schemaName
  )

  const conflict = sameDatabase && (!single || (sourceTableName && sourceTableName === effectiveTargetTable))
  const ready =
    source.ready && target.ready && !conflict && (!single || (source.table && (!target.tableName || target.table)))

  /** 按源表结构在目标库建表（不含外键，避免跨库引用顺序问题） */
  const createTargetTable = async (pair) => {
    const definition = await backend.tables.getDefinition(
      Number(sourceConnectionId),
      sourceDatabaseName,
      pair.sourceTable, source.schemaName
    )
    if (!definition.success || !definition.columns?.length)
      return { success: false, message: definition.message || '无法读取源表结构' }
    const sizedTypes = new Set(['CHAR', 'VARCHAR', 'BINARY', 'VARBINARY'])
    const temporalTypes = new Set(['DATETIME', 'TIMESTAMP', 'DATE', 'TIME'])
    // TEXT/BLOB/JSON 列不允许非 NULL 默认值；数值列空串默认值在严格模式下同样非法
    const noDefaultValueTypes = new Set([
      'TINYTEXT',
      'TEXT',
      'MEDIUMTEXT',
      'LONGTEXT',
      'TINYBLOB',
      'BLOB',
      'MEDIUMBLOB',
      'LONGBLOB',
      'JSON'
    ])
    const numericTypes = new Set([
      'TINYINT',
      'SMALLINT',
      'MEDIUMINT',
      'INT',
      'BIGINT',
      'DECIMAL',
      'FLOAT',
      'DOUBLE',
      'BIT',
      'YEAR'
    ])
    const validTemporalDefault = /^(CURRENT_TIMESTAMP(\(\d\))?|\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}:\d{2})?)$/i
    // 时间列的小数秒精度只存在于 typeDefinition（如 timestamp(3)），取出填入 length 以免建表丢失精度
    const temporalPrecision = (column) => {
      if (column.type !== 'TIMESTAMP' && column.type !== 'DATETIME' && column.type !== 'TIME') return column.length
      if (/^\d$/.test(column.length) && Number(column.length) > 0) return column.length
      const matched = /\((\d)\)$/.exec(column.typeDefinition ?? '')
      return matched && Number(matched[1]) > 0 ? matched[1] : ''
    }
    const columns = definition.columns.map((column) => {
      // 统一清理目标引擎不接受的默认值，避免建表被单个字段阻断
      let defaultValue = column.defaultValue
      if (defaultValue != null) {
        if (temporalTypes.has(column.type) && !validTemporalDefault.test(String(defaultValue)))
          defaultValue = undefined
        else if (noDefaultValueTypes.has(column.type)) defaultValue = undefined
        else if (numericTypes.has(column.type) && String(defaultValue).trim() === '') defaultValue = undefined
      }
      return {
        ...column,
        defaultValue,
        // 目标引擎生成 DDL 需要长度/精度，缺失时补默认值
        length:
          temporalPrecision(column) ||
          (sizedTypes.has(column.type) ? '255' : column.type === 'DECIMAL' ? '10' : ''),
        decimals: column.decimals || (column.type === 'DECIMAL' ? '0' : '')
      }
    })
    const created = await backend.tables.create({
      connectionId: Number(targetConnectionId),
      databaseName: targetDatabaseName,
      schemaName: target.schemaName,
      tableName: pair.targetTable,
      tableComment: definition.tableComment ?? '',
      columns,
      indexes: definition.indexes ?? [],
      foreignKeys: []
    })
    return created.success ? created : { success: false, message: created.message, sql: created.sql }
  }

  async function prepareTransfer() {
    if (!ready || preparing || busy) return
    setError('')
    setPreparing(true)
    try {
      const [srcTables, dstTables] = await Promise.all([
        loadTables(Number(sourceConnectionId), sourceDatabaseName, source.schemaName),
        loadTables(Number(targetConnectionId), targetDatabaseName, target.schemaName)
      ])
      const selected = single ? srcTables.filter((t) => t.name === sourceTableName) : srcTables
      if (!selected.length) throw Error(single ? '源表已不存在，请重新选择' : '源数据库没有可传输的表')
      const targetNames = new Set(dstTables.map((t) => t.name))
      if (single && target.tableName && !targetNames.has(target.tableName))
        throw Error('目标表已不存在，请重新选择')
      const pairs = selected.map((table) => {
        const targetTable = single ? effectiveTargetTable : table.name
        return {
          sourceTable: table.name,
          targetTable,
          action: targetNames.has(targetTable) ? 'transfer' : 'create'
        }
      })
      setPlan({
        sourceLabel: [source.label, sourceDatabaseName, source.schemaName].filter(Boolean).join(' / '),
        targetLabel: [target.label, targetDatabaseName, target.schemaName].filter(Boolean).join(' / '),
        pairs,
        clearTarget: clearTarget && pairs.some((pair) => pair.action === 'transfer')
      })
    } catch (err) {
      setError(err.message || '加载数据表失败')
    } finally {
      setPreparing(false)
    }
  }

  async function executeTransfer() {
    if (!plan || busy || result) return
    const currentPlan = plan
    const pageSize = getPreference('batchSize')
    const stopOnError = getPreference('transferError') === 'stop'
    function requestDecision(info) {
      if (stopOnError) throw Error(info.table + ' · ' + (info.message || '数据传输失败'))
      return new Promise((resolve) => {
        setFailure(info)
        decisionRef.current = (decision) => {
          decisionRef.current = null
          setFailure(null)
          resolve(decision)
        }
      })
    }
    cancelRef.current = false
    setCancelling(false)
    setBusy(true)
    const skipped = []
    const startedAt = Date.now()
    setProgress({
      totalTables: currentPlan.pairs.length,
      completedTables: 0,
      currentTable: currentPlan.pairs[0].sourceTable,
      currentAction: currentPlan.pairs[0].action,
      createdTables: 0,
      currentTableRows: 0,
      pages: 0,
      transferredRows: 0,
      failedTables: 0,
      skipped: [],
      startedAt
    })
    let failed = 0
    let rows = 0
    let createdTables = 0
    let pages = 0
    let firstError = ''
    let cancelled = false
    try {
      for (let index = 0; index < currentPlan.pairs.length; index += 1) {
        if (cancelRef.current) {
          cancelled = true
          break
        }
        const pair = currentPlan.pairs[index]
        let needCreate = pair.action === 'create'
        let offset = 0
        let firstPage = true
        let tableRows = 0
        let tableDone = false
        let tableSkipped = false
        while (!tableDone && !tableSkipped) {
          if (cancelRef.current) {
            cancelled = true
            break
          }
          if (needCreate) {
            setProgress((prev) =>
              prev
                ? { ...prev, currentTable: pair.sourceTable, currentAction: 'create', currentTableRows: 0 }
                : prev
            )
            const created = await createTargetTable(pair)
            if (cancelRef.current) {
              cancelled = true
              break
            }
            // 确认计划后出现的同名表不能当作已获准写入的目标。
            if (!created.success) {
              const decision = await requestDecision({
                table: pair.sourceTable,
                stage: 'create',
                offset: 0,
                pageEndOffset: 0,
                written: 0,
                message: created.message,
                sql: created.sql ?? '',
                readRows: 0
              })
              if (decision.type === 'stop') {
                cancelled = true
                break
              }
              if (decision.type === 'skip') {
                tableSkipped = true
                failed += 1
                if (!firstError) firstError = `${pair.sourceTable}：建表失败：${created.message}`
                break
              }
              if (decision.type === 'resume') {
                // 用户已手动执行建表语句，视为建表完成，继续传输数据
                needCreate = false
                createdTables += 1
                setProgress((prev) => (prev ? { ...prev, createdTables, currentAction: 'transfer' } : prev))
                continue
              }
              continue // 重试建表
            }
            needCreate = false
            if (created.success) {
              createdTables += 1
              setProgress((prev) => (prev ? { ...prev, createdTables, currentAction: 'transfer' } : prev))
            }
          }
          setProgress((prev) =>
            prev
              ? { ...prev, currentTable: pair.sourceTable, currentAction: 'transfer', currentTableRows: tableRows }
              : prev
          )
          activeTask.current = crypto.randomUUID()
          const page = await backend.tables.transferDataPage({
            taskId: activeTask.current,
            sourceConnectionId: Number(sourceConnectionId),
            sourceDatabaseName,
            sourceSchemaName: source.schemaName,
            targetSchemaName: target.schemaName,
            sourceTableName: pair.sourceTable,
            targetConnectionId: Number(targetConnectionId),
            targetDatabaseName,
            targetTableName: pair.targetTable,
            offset,
            limit: pageSize,
            clearFirst: firstPage && currentPlan.clearTarget && pair.action === 'transfer'
          })
          activeTask.current = null
          firstPage = false
          if (!page.success) {
            const writtenRows = page.writtenRows ?? 0
            tableRows += writtenRows
            rows += writtenRows
            setProgress((prev) => ({ ...prev, currentTableRows: tableRows, transferredRows: rows }))
            if (cancelRef.current) {
              cancelled = true
              break
            }
            const resumeOffset = page.nextOffset ?? offset
            const pageEndOffset = offset + (page.readRows ?? 0)
            const decision = await requestDecision({
              table: pair.sourceTable,
              stage: 'transfer',
              offset: resumeOffset,
              pageEndOffset,
              written: tableRows,
              message: page.message,
              sql: page.failedSql ?? '',
              readRows: page.readRows ?? 0
            })
            if (decision.type === 'retry') {
              offset = resumeOffset
              // 断点为 0 说明还没有数据写入本表，重试时允许重做"传输前清空"
              if (offset === 0) firstPage = true
              continue
            }
            if (decision.type === 'resume') {
              // 用户已手动执行修复后的 SQL，本页视为处理完毕，从本页末尾继续
              const applied = Math.max(0, decision.skippedRows - writtenRows)
              tableRows += applied
              rows += applied
              offset = decision.offset
              setProgress((prev) =>
                prev ? { ...prev, currentTableRows: tableRows, transferredRows: rows } : prev
              )
              continue
            }
            if (decision.type === 'skip') {
              tableSkipped = true
              failed += 1
              if (!firstError) firstError = `${pair.sourceTable}：${page.message}`
              break
            }
            cancelled = true
            break
          }
          tableRows += page.writtenRows ?? 0
          rows += page.writtenRows ?? 0
          pages += 1
          offset = page.nextOffset ?? offset + (page.readRows ?? 0)
          setProgress((prev) =>
            prev
              ? {
                  ...prev,
                  currentTableRows: tableRows,
                  transferredRows: rows,
                  pages
                }
              : prev
          )
          if (page.done || !(page.readRows ?? 0)) tableDone = true
        }
        if (cancelled) break
        if (tableDone || tableSkipped) {
          if (tableSkipped) skipped.push(pair.sourceTable)
          setProgress((prev) =>
            prev
              ? { ...prev, completedTables: prev.completedTables + 1, failedTables: failed, skipped: [...skipped] }
              : prev
          )
        }
      }

      setResult({
        status: cancelled ? 'stopped' : failed ? 'partial' : 'success',
        error: firstError,
        elapsed: Date.now() - startedAt
      })
    } catch (err) {
      setResult({ status: 'error', error: err.message || '数据传输失败', elapsed: Date.now() - startedAt })
    } finally {
      setBusy(false)
      setCancelling(false)
      setFailure(null)
      decisionRef.current = null
      // 重新读取目标库，让新建的表在下次配置和资源管理器中可见。
      loadTables(Number(targetConnectionId), targetDatabaseName, target.schemaName).catch(() =>
        setError('刷新目标库失败，请重新选择数据库')
      )
    }
  }

  function goBack() {
    setPlan(null)
    setResult(null)
    setProgress(null)
    setError('')
  }

  function stop() {
    cancelRef.current = true
    if (activeTask.current) void backend.transfer?.cancel?.(activeTask.current)
    setCancelling(true)
    decisionRef.current?.({ type: 'stop' })
  }

  return {
    ready,
    conflict,
    preparing,
    busy,
    plan,
    progress,
    failure,
    result,
    error,
    cancelling,
    prepareTransfer,
    executeTransfer,
    stop,
    goBack,
    clearError: () => setError(''),
    decide: (type) => decisionRef.current?.({ type, offset: failure.pageEndOffset, skippedRows: failure.readRows })
  }
}
