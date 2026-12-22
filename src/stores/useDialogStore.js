import { create } from 'zustand'
export const useDialogStore = create((set) => ({
  sidebarInfo: null,
  palette: null,
  documentPicker: false,
  showConnectionDialog: false,
  editingConnection: null,
  connectionDefaults: null,
  showConnectionGroupDialog: false,
  creatingConnectionGroup: false,
  settingsCategory: 'database',
  showAboutDialog: false,
  databaseDialog: null,
  tablePicker: null,
  renameTableDialog: null,
  renameTableName: '',
  renamingTable: false,
  renameTableError: '',
  tableInfoDialog: null,
  exportSqlDialog: null,
  importPreviewData: null,
  exportDataDialog: null,
  runSqlFilePreviewData: null,
  exportSqlPreviewDialog: null,
  copyTableDialog: null,
  processListDialog: null,
  showExportConfigDialog: false,
  showImportConfigDialog: false,
  importConfigPreviewData: null,
  actions: {
    setPalette: (palette) => set({ palette }),
    setDocumentPicker: (documentPicker) => set({ documentPicker }),
    setSidebarInfo: (sidebarInfo) => set({ sidebarInfo }),
    newConnection: (category, groupId) =>
      set({ showConnectionDialog: true, editingConnection: null, connectionDefaults: { category, groupId } }),
    setShowConnectionDialog: (open) => set({ showConnectionDialog: open, connectionDefaults: null }),
    setEditingConnection: (editingConnection) => set({ editingConnection }),
    createConnectionGroup: () => set({ showConnectionGroupDialog: true, creatingConnectionGroup: true }),
    setShowConnectionGroupDialog: (open) =>
      set({ showConnectionGroupDialog: open, creatingConnectionGroup: false }),
    setShowAboutDialog: (open) => set({ showAboutDialog: open }),
    setDatabaseDialog: (databaseDialog) => set({ databaseDialog }),
    setTablePicker: (tablePicker) => set({ tablePicker }),
    setRenameTableDialog: (renameTableDialog) => set({ renameTableDialog }),
    setRenameTableName: (renameTableName) => set({ renameTableName }),
    setRenamingTable: (renamingTable) => set({ renamingTable }),
    setRenameTableError: (renameTableError) => set({ renameTableError }),
    setTableInfoDialog: (tableInfoDialog) => set({ tableInfoDialog }),
    setExportSqlDialog: (exportSqlDialog) => set({ exportSqlDialog }),
    setImportPreviewData: (importPreviewData) => set({ importPreviewData }),
    setExportDataDialog: (exportDataDialog) => set({ exportDataDialog }),
    setRunSqlFilePreviewData: (runSqlFilePreviewData) => set({ runSqlFilePreviewData }),
    setExportSqlPreviewDialog: (exportSqlPreviewDialog) => set({ exportSqlPreviewDialog }),
    setCopyTableDialog: (copyTableDialog) => set({ copyTableDialog }),
    setProcessListDialog: (processListDialog) => set({ processListDialog }),
    setShowExportConfigDialog: (open) => set({ showExportConfigDialog: open }),
    setShowImportConfigDialog: (open) => set({ showImportConfigDialog: open }),
    setImportConfigPreviewData: (data) => set({ importConfigPreviewData: data }),
    openRenameTableDialog: (connection, database, table) => {
      set({
        renameTableDialog: { connection, database, table },
        renameTableName: table.name,
        renameTableError: ''
      })
    },
    openTableInfoDialog: (connection, database, table) => {
      set({ tableInfoDialog: { connection, database, table } })
    },
    openTablePicker: (connection, database, mode, sidebarFormat) => {
      set({ tablePicker: { connection, database, mode, sidebarFormat } })
    }
  }
}))
