import {
  ArrowsClockwise,
  CaretDown,
  CaretRight,
  ClipboardText,
  Copy,
  DownloadSimple,
  FilePlus,
  FileSql,
  FolderOpen,
  MagnifyingGlass,
  PencilSimple,
  Trash,
  CopySimple
} from '@phosphor-icons/react'
import { backend } from '@/services/backend'
import { useSavedQueries } from '../../stores/useSavedQueries'
import { useQueryTabsStore } from '../../stores/tabs/useQueryTabs'
import { action, copy, dangerous, divider } from './actions'

function newQuery({ connection, database }, ctx, initialSql = '', title) {
  return ctx.addQueryTab({
    connectionId: connection.id,
    connectionName: connection.name,
    databaseName: database.name,
    initialSql,
    title,
    autoRun: false
  })
}

async function openSqlFile(menu, ctx) {
  const file = await new Promise((resolve) => {
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.accept = '.sql'
    picker.onchange = () => resolve(picker.files?.[0])
    picker.oncancel = () => resolve(null)
    picker.click()
  })
  if (!file) return
  if (!/\.sql$/i.test(file.name)) throw Error('请选择 SQL 文件')
  const text = await file.text()
  if (!text.trim()) throw Error('SQL 文件内容为空')
  newQuery(menu, ctx, text, file.name)
}

export function getQueryGroupCommands({ menu }) {
  return [
    action('query-new', '新建查询', FilePlus, newQuery),
    action('query-file', '打开 SQL 文件…', FolderOpen, openSqlFile),
    divider('browse'),
    action('query-search', '查找查询', MagnifyingGlass, () => {
      if (!menu.expanded) menu.toggle()
      menu.find()
    }),
    action(
      'query-toggle',
      menu.expanded ? '收起查询' : '展开查询',
      menu.expanded ? CaretRight : CaretDown,
      menu.toggle
    ),
    action('query-reload', '刷新查询', ArrowsClockwise, async (_, ctx) => {
      await useSavedQueries.getState().reload()
      ctx.showToast('success', '查询列表已刷新')
    })
  ]
}

function chooseName(ctx, query, duplicate, dirty = false) {
  const names = new Set(
    useSavedQueries
      .getState()
      .items.filter((q) => q.scope === query.scope && (duplicate || q.id !== query.id))
      .map((q) => q.name.toLowerCase())
  )
  let name = query.name
  if (duplicate) {
    let i = 1
    do {
      const suffix = i === 1 ? ' 副本' : ' 副本 ' + i
      name = query.name.slice(0, 128 - suffix.length) + suffix
      i++
    } while (names.has(name.toLowerCase()))
  }
  return ctx.showInputDialog({
    title: duplicate ? '创建查询副本' : '重命名查询',
    icon: duplicate ? CopySimple : PencilSimple,
    message:
      duplicate && dirty
        ? '副本使用已保存的 SQL，不包含尚未保存的修改。'
        : ctx.menu.connection.name + ' / ' + ctx.menu.database.name,
    defaultValue: name,
    placeholder: '请输入查询名称',
    maxLength: 128,
    confirmLabel: duplicate ? '创建副本' : '保存',
    validate: (value) => (names.has(value.toLowerCase()) ? '此数据库已有同名查询，请换一个名称' : '')
  })
}

export function getSavedQueryCommands({ menu }) {
  const { connection, database, query } = menu
  const { id, scope, name, sql } = query
  const tabs = useQueryTabsStore.getState()
  const tab = tabs.queryTabs.find((item) => item.context.savedQueryId === id)
  const dirty = tab && tabs.dirtyQueryIds.has(tab.id)
  return [
    action('query-open', '打开查询', FileSql, () => tabs.openSavedQuery(connection, database, query)),
    action('query-new', '新建查询', FilePlus, newQuery),
    divider('edit'),
    action('query-rename', '重命名查询', PencilSimple, async (_, ctx) => {
      const next = await chooseName(ctx, query, false)
      if (!next || next === name) return
      await useSavedQueries.getState().save({ id, scope, name: next })
      ctx.showToast('success', '查询已重命名')
    }),
    action('query-duplicate', '创建查询副本', CopySimple, async (_, ctx) => {
      const next = await chooseName(ctx, query, true, dirty)
      if (!next) return
      const saved = await useSavedQueries.getState().save({ scope, name: next, sql })
      tabs.openSavedQuery(connection, database, saved)
    }),
    divider('copy'),
    action('query-copy-sql', dirty ? '复制已保存的 SQL' : '复制 SQL', ClipboardText, (_, ctx) => copy(sql, ctx)),
    action('query-copy-name', '复制名称', Copy, (_, ctx) => copy(name, ctx)),
    action('query-export', dirty ? '导出已保存的 SQL' : '导出 SQL', DownloadSimple, async (_, ctx) => {
      const filename = name.replace(/[\\/:*?"<>|]/g, '_').replace(/\.sql$/i, '') + '.sql'
      const result = await backend.saveTextFile({ content: sql, kind: 'sql', defaultFileName: filename })
      if (result.success && !result.canceled) ctx.showToast('success', result.message || '已请求下载')
      return result
    }),
    divider('delete'),
    action(
      'query-delete',
      '删除查询',
      Trash,
      async (_, ctx) => {
        if (
          !(await ctx.confirm({
            title: '删除查询',
            message: '确定要删除查询"' + name + '"吗？',
            detail: tab
              ? '将删除本机保存的查询，编辑器内容会保留在未命名标签中。'
              : '仅删除本机保存的查询，不影响数据库中的数据。',
            confirmLabel: '删除查询'
          }))
        )
          return
        await useSavedQueries.getState().remove(query)
        ctx.showToast('success', '查询已删除')
      },
      dangerous
    )
  ]
}
