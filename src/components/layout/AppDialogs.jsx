import { download, notify } from '../sidebar-menu/actions'
import { useToast } from '../../contexts/ToastContext'
import { backend } from '@/services/backend'
// ── 弹窗 / 对话框 ─────────────────────────────────────────
import ConnectionDialog from '../ConnectionDialog'
import SidebarInfoDialog from '../SidebarInfoDialog'
import ConnectionGroupDialog from '../ConnectionGroupDialog'
import DatabaseDialog from '../DatabaseDialog'
import RenameTableDialog from '../RenameTableDialog'
import TableInfoDialog from '../TableInfoDialog'
import TablePickerDialog from '../TablePickerDialog'
import CopyTableDialog from '../CopyTableDialog'
import AboutDialog from '../AboutDialog'
import ProcessListDialog from '../ProcessListDialog'
// ── 模态框 / 预览 ─────────────────────────────────────────
import UnsavedChangesModal from '../UnsavedChangesModal'
import ImportPreviewModal from '../ImportPreviewModal'
import ExportDataPreviewModal from '../ExportDataPreviewModal'
import ExportSqlPreviewModal from '../ExportSqlPreviewModal'
import ExportConfigDialog from '../ExportConfigDialog'
import ImportConfigDialog from '../ImportConfigDialog'
import RunSqlFileModal from '../RunSqlFileModal'
// ── 状态管理 ─────────────────────────────────────────────
import { useConnectionStore } from '../../stores/useConnectionStore'
import { useDialogStore } from '../../stores/useDialogStore'
import { useTableDesignerTabsStore } from '../../stores/tabs/useTableDesignerTabs'
import { useTabStore } from '../../stores/useTabStore'
import { useOverlayLock } from '../../stores/useOverlayStore'
/**
 * 全局对话框装配：连接/数据库/表/设置/导入导出等弹窗统一在此渲染，
 * 让 App 只负责布局组合。对话框状态来自 dialog store，操作结果经 tableOps 回写。
 */
export function AppDialogs({ tableOps }) {
  const activeSection = useTabStore((s) => s.activeSection)
  const settingsCategory = useDialogStore((s) => s.settingsCategory)
  const section = activeSection === 'settings' ? settingsCategory : activeSection
  const toast = useToast()
  const creatingConnectionGroup = useDialogStore((s) => s.creatingConnectionGroup)
  const connectionDefaults = useDialogStore((s) => s.connectionDefaults)
  const showConnectionDialog = useDialogStore((s) => s.showConnectionDialog)
  const sidebarInfo = useDialogStore((s) => s.sidebarInfo)
  const editingConnection = useDialogStore((s) => s.editingConnection)
  const showConnectionGroupDialog = useDialogStore((s) => s.showConnectionGroupDialog)
  const showAboutDialog = useDialogStore((s) => s.showAboutDialog)
  const databaseDialog = useDialogStore((s) => s.databaseDialog)
  const tablePicker = useDialogStore((s) => s.tablePicker)
  const renameTableDialog = useDialogStore((s) => s.renameTableDialog)
  const renameTableName = useDialogStore((s) => s.renameTableName)
  const renamingTable = useDialogStore((s) => s.renamingTable)
  const renameTableError = useDialogStore((s) => s.renameTableError)
  const tableInfoDialog = useDialogStore((s) => s.tableInfoDialog)
  const importPreviewData = useDialogStore((s) => s.importPreviewData)
  const exportDataDialog = useDialogStore((s) => s.exportDataDialog)
  const runSqlFilePreviewData = useDialogStore((s) => s.runSqlFilePreviewData)
  const exportSqlPreviewDialog = useDialogStore((s) => s.exportSqlPreviewDialog)
  const copyTableDialog = useDialogStore((s) => s.copyTableDialog)
  const processListDialog = useDialogStore((s) => s.processListDialog)
  const showExportConfigDialog = useDialogStore((s) => s.showExportConfigDialog)
  const showImportConfigDialog = useDialogStore((s) => s.showImportConfigDialog)
  const importConfigPreviewData = useDialogStore((s) => s.importConfigPreviewData)
  const dialogActions = useDialogStore((s) => s.actions)
  const connActions = useConnectionStore((s) => s.actions)
  const pendingCloseTab = useTableDesignerTabsStore((s) => s.pendingCloseTab)
  const forceCloseTableDesigner = useTableDesignerTabsStore((s) => s.forceCloseTableDesigner)
  const setPendingCloseTab = useTableDesignerTabsStore((s) => s.setPendingCloseTab)
  const renameTableInTabs = useTabStore((s) => s.renameTableInTabs)
  const dialogOpen = Boolean(
    sidebarInfo ||
      showConnectionDialog ||
      showConnectionGroupDialog ||
      databaseDialog ||
      tablePicker ||
      renameTableDialog ||
      tableInfoDialog ||
      showAboutDialog ||
      pendingCloseTab ||
      importPreviewData ||
      exportDataDialog ||
      runSqlFilePreviewData ||
      exportSqlPreviewDialog ||
      copyTableDialog ||
      processListDialog ||
      showExportConfigDialog ||
      showImportConfigDialog ||
      importConfigPreviewData
  )
  useOverlayLock(dialogOpen)
  return (
    <>
      {sidebarInfo && <SidebarInfoDialog {...sidebarInfo} onClose={() => dialogActions.setSidebarInfo(null)} />}
      {showConnectionDialog && (
        <ConnectionDialog
          defaults={connectionDefaults ?? { category: section }}
          editingConnection={editingConnection}
          onClose={() => {
            dialogActions.setShowConnectionDialog(false)
            dialogActions.setEditingConnection(null)
          }}
          onSaved={() => void tableOps.handleConnectionSaved()}
        />
      )}
      {showConnectionGroupDialog && (
        <ConnectionGroupDialog
          category={section}
          initialCreating={creatingConnectionGroup}
          onClose={() => dialogActions.setShowConnectionGroupDialog(false)}
          onChanged={() => {
            connActions.setGroupsRefreshRequest((prev) => prev + 1)
            void connActions.loadConnections()
          }}
        />
      )}
      {databaseDialog && (
        <DatabaseDialog
          connection={databaseDialog.connection}
          database={databaseDialog.database}
          onClose={() => dialogActions.setDatabaseDialog(null)}
          onSaved={() => void tableOps.handleDatabaseSaved()}
        />
      )}
      {tablePicker && (
        <TablePickerDialog
          database={tablePicker.database}
          sidebarFormat={tablePicker.sidebarFormat}
          mode={tablePicker.mode}
          onClose={() => dialogActions.setTablePicker(null)}
          onConfirm={(table) => {
            const picker = tablePicker
            dialogActions.setTablePicker(null)
            if (picker.sidebarFormat) {
              const target = { ...picker, table, schemaName: table.schemaName }
              const request =
                picker.mode === 'import'
                  ? notify(target, toast, 'importData')
                  : download(target, toast, picker.sidebarFormat)
              void request.catch((error) => toast.showToast('error', error.message))
              return
            }
            if (picker.mode === 'import')
              void tableOps.handleImportTable(picker.connection, picker.database, table)
            else void tableOps.handleExportTable(picker.connection, picker.database, table)
          }}
        />
      )}
      {renameTableDialog && (
        <RenameTableDialog
          engine={renameTableDialog.connection.engine}
          databaseName={renameTableDialog.database.name}
          currentName={renameTableDialog.table.name}
          name={renameTableName}
          saving={renamingTable}
          error={renameTableError}
          onNameChange={(name) => {
            dialogActions.setRenameTableName(name)
            dialogActions.setRenameTableError('')
          }}
          onCancel={() => {
            if (renamingTable) return
            dialogActions.setRenameTableDialog(null)
            dialogActions.setRenameTableError('')
          }}
          onSave={() => void tableOps.handleRenameTable(renameTableInTabs)}
        />
      )}
      {tableInfoDialog && (
        <TableInfoDialog
          connection={tableInfoDialog.connection}
          database={tableInfoDialog.database}
          table={tableInfoDialog.table}
          onClose={() => dialogActions.setTableInfoDialog(null)}
        />
      )}
      {showAboutDialog && <AboutDialog onClose={() => dialogActions.setShowAboutDialog(false)} />}
      {pendingCloseTab && (
        <UnsavedChangesModal
          tableName={pendingCloseTab.tableName}
          onSave={async () => {
            const saveFn = useTableDesignerTabsStore.getState().saveHandlers.get(pendingCloseTab.id)
            setPendingCloseTab(null)
            useTabStore.getState().activateWorkspaceTab({ id: pendingCloseTab.id, kind: 'tables' })
            if (saveFn && (await saveFn())) {
              forceCloseTableDesigner(pendingCloseTab.id)
            }
          }}
          onDiscard={() => {
            forceCloseTableDesigner(pendingCloseTab.id)
          }}
          onCancel={() => {
            setPendingCloseTab(null)
          }}
        />
      )}
      {importPreviewData && (
        <ImportPreviewModal
          data={importPreviewData}
          onClose={() => dialogActions.setImportPreviewData(null)}
          onSuccess={() => void connActions.loadConnections()}
        />
      )}
      {exportDataDialog && (
        <ExportDataPreviewModal
          connection={exportDataDialog.connection}
          database={exportDataDialog.database}
          table={exportDataDialog.table}
          onClose={() => dialogActions.setExportDataDialog(null)}
        />
      )}
      {runSqlFilePreviewData && (
        <RunSqlFileModal
          data={runSqlFilePreviewData}
          onClose={() => dialogActions.setRunSqlFilePreviewData(null)}
          onSuccess={() => void connActions.loadConnections()}
        />
      )}
      {exportSqlPreviewDialog && (
        <ExportSqlPreviewModal
          connection={exportSqlPreviewDialog.connection}
          database={exportSqlPreviewDialog.database}
          table={exportSqlPreviewDialog.table}
          initialIncludeData={exportSqlPreviewDialog.includeData}
          onClose={() => dialogActions.setExportSqlPreviewDialog(null)}
          onConfirmExport={(includeData) =>
            backend.databases.exportSql(
              exportSqlPreviewDialog.connection.id,
              exportSqlPreviewDialog.database.name,
              exportSqlPreviewDialog.table?.name,
              includeData,
              exportSqlPreviewDialog.table?.schemaName
            )
          }
        />
      )}
      {copyTableDialog && (
        <CopyTableDialog
          connection={copyTableDialog.connection}
          database={copyTableDialog.database}
          table={copyTableDialog.table}
          includeData={copyTableDialog.includeData}
          onClose={() => dialogActions.setCopyTableDialog(null)}
        />
      )}
      {processListDialog && (
        <ProcessListDialog
          connection={processListDialog.connection}
          onClose={() => dialogActions.setProcessListDialog(null)}
        />
      )}
      {showExportConfigDialog && (
        <ExportConfigDialog section={section} onClose={() => dialogActions.setShowExportConfigDialog(false)} />
      )}
      {showImportConfigDialog && (
        <ImportConfigDialog section={section} onClose={() => dialogActions.setShowImportConfigDialog(false)} />
      )}
      {importConfigPreviewData && (
        <ImportConfigDialog
          section={section}
          initialFilePath={importConfigPreviewData.filePath}
          initialGroups={importConfigPreviewData.groups}
          initialConnections={importConfigPreviewData.connections}
          onClose={() => dialogActions.setImportConfigPreviewData(null)}
        />
      )}
      {tableOps.confirmDialog}
    </>
  )
}
export default AppDialogs
