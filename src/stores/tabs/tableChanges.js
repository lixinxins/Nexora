import { useTableDesignerTabsStore } from './useTableDesignerTabs'
import { useTableDataTabsStore } from './useTableDataTabs'
import { useTabStore } from '../useTabStore'
import { invalidateTableDataCache } from '../../utils/table-data-cache'

export function affectedTableTabs(connectionId, databaseName, tables) {
  const matches = (tab) =>
    tab.connection.id === connectionId &&
    tab.database.name === databaseName &&
    tab.table &&
    tables.some((table) => table.name === tab.table.name && table.schemaName === tab.table.schemaName)
  const data = useTableDataTabsStore.getState()
  const designer = useTableDesignerTabsStore.getState()
  const dataTabs = data.tableDataTabs.filter(matches)
  const designers = designer.tableDialogs.filter(matches)
  const dirty =
    dataTabs.some((tab) => data.dirtyDataTabIds.has(tab.id)) ||
    designers.some((tab) => designer.dirtyTabs.has(tab.id))
  return { dataTabs, designers, dirty }
}

export function syncChangedTables(connectionId, databaseName, tables, action) {
  for (const table of tables) invalidateTableDataCache(connectionId, databaseName, table.name)
  const { dataTabs, designers } = affectedTableTabs(connectionId, databaseName, tables)
  const data = useTableDataTabsStore.getState()
  const designer = useTableDesignerTabsStore.getState()
  if (action === 'delete') {
    // A pin should not outlive its deleted table. Never discard a newer local draft.
    const close = (tab, dirty, closeTab) => {
      if (dirty.has(tab.id)) return
      const tabs = useTabStore.getState()
      if (tabs.pinnedTabIds.has(tab.id)) tabs.togglePinTab(tab.id)
      closeTab(tab.id)
    }
    for (const tab of dataTabs) close(tab, data.dirtyDataTabIds, data.closeTableData)
    for (const tab of designers) close(tab, designer.dirtyTabs, designer.closeTableDesigner)
  } else if (dataTabs.length) {
    useTableDataTabsStore.setState({
      tableDataTabs: data.tableDataTabs.map((tab) =>
        dataTabs.includes(tab) && !data.dirtyDataTabIds.has(tab.id)
          ? { ...tab, revision: (tab.revision ?? 0) + 1 }
          : tab
      )
    })
  }
}
