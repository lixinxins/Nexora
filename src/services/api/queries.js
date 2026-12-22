import { getPreference } from '../../stores/usePreferences.js'
import { action, change, invalidateData, request } from './client.js'

export const queries = {
  execute: (connectionId, databaseName, sql, sessionId, limit = 5000, schemaName) =>
    change('queries_execute', {
      connectionId,
      databaseName,
      sql,
      sessionId,
      schemaName,
      limit,
      historyDays: getPreference('historyDays')
    }),
  async run(input, progress) {
    // 语句失败也可能已提交部分变更。通信失败时交给编辑器提示执行状态未知。
    const result = await request(
      'queries_run',
      {
        ...input,
        size: getPreference('sqlLimit'),
        timeoutSeconds: getPreference('queryTimeout'),
        historyDays: getPreference('historyDays')
      },
      progress ?? (() => {})
    )
    if (!Array.isArray(result?.statementResults)) throw new Error(result?.message || '后台未返回语句执行结果')
    if (!input.readOnly && !input.plan) invalidateData()
    return result
  },
  cancel: (jobId) => action('queries_cancel', { jobId }),
  fetchMore: (connectionId, databaseName, cursorId) =>
    action('queries_fetch_more', {
      connectionId,
      databaseName,
      cursorId,
      timeoutSeconds: getPreference('queryTimeout')
    }),
  closeCursor: (cursorId) => action('queries_close_cursor', { cursorId }),
  releaseSession: (sessionId) => action('queries_release_session', { sessionId }),
  beginTransaction: (connectionId, databaseName, sessionId) =>
    action('queries_begin_transaction', { connectionId, databaseName, sessionId }),
  commitTransaction: (sessionId) => change('queries_commit_transaction', { sessionId }),
  rollbackTransaction: (sessionId) => action('queries_rollback_transaction', { sessionId }),
  updateRow: (input) => change('queries_update_row', input),
  history: (connectionId, options) =>
    request('queries_history', { connectionId, historyDays: getPreference('historyDays'), options }),
  clearHistory: () => action('queries_clear_history')
}
