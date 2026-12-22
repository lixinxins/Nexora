import { Files, FilePlus, BookOpen } from '@phosphor-icons/react'
import { useDocTabsStore } from '../../stores/tabs/useDocTabs'
import { action, submenu } from './actions'
export function relatedDocuments(m) {
  const id = m.connection.id,
    db = m.database?.name,
    table = typeof m.table === 'string' ? m.table : m.table?.name
  const schema = m.table?.schemaName || m.schemaName
  const name = [m.connection.name, db, schema, table].filter(Boolean).join(' / ')
  const link = { id, db, schema, table }
  return submenu('related-documents', '关联文档', Files, [
    action('list-related', '查看关联文档', BookOpen, async () => {
      await useDocTabsStore.getState().hydrate()
      useDocTabsStore.setState({ resource: { ...link, name } })
      useDocTabsStore.getState().library('resource')
    }),
    action('new-related', '新建说明文档', FilePlus, async () => {
      await useDocTabsStore.getState().hydrate()
      const sections = table
        ? ['用途', '字段说明', '索引和约束', '变更记录']
        : db
          ? ['用途', '数据结构', '维护记录']
          : ['环境说明', '部署步骤', '维护记录']
      useDocTabsStore
        .getState()
        .openDocTab({
          title: (table || db || m.connection.name) + ' · 说明',
          content: '# ' + name + '\n\n' + sections.map((h) => '## ' + h + '\n\n').join(''),
          connectionName: m.connection.name,
          databaseName: db || '',
          links: [link]
        })
    })
  ])
}
