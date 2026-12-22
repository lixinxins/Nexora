import {
  ArrowsLeftRight,
  Code,
  Database,
  FlowArrow,
  GitDiff,
  UploadSimple,
  DownloadSimple,
  ListChecks,
  BookOpen,
  FileSql,
  HardDrives,
  ArrowCounterClockwise
} from '@phosphor-icons/react'
import { isMock } from '@/services/backend'

export const toolboxItems = [
  ['transfer', '数据传输', ArrowsLeftRight, '数据迁移', '复制表结构和数据，配置字段映射'],
  ['import', '数据导入', UploadSimple, '数据迁移', '预览并导入 CSV 或 Excel'],
  ['export', '数据导出', DownloadSimple, '数据迁移', '导出指定表和字段'],
  ['script', '执行 SQL 文件', FileSql, '数据迁移', '先预览脚本，再执行'],
  ['schema', '结构对比', GitDiff, '对比与同步', '比较字段、约束和对象定义，同步表结构'],
  ['data', '数据对比', Database, '对比与同步', '按组合键查找差异，按需同步记录'],
  ['er', 'ER 关系图', FlowArrow, '数据库设计', '查看表关系，编辑布局并导出'],
  ['dictionary', '数据字典', BookOpen, '数据库设计', '查看、搜索和导出字段信息'],
  ['routine', '存储过程编辑器', Code, '数据库设计', '编辑、发布、调用存储过程和函数'],
  ['backup', '数据库备份', HardDrives, '数据库运维', '导出表结构和数据的 SQL 脚本'],
  ['restore', '数据库恢复', ArrowCounterClockwise, '数据库运维', '预览 SQL 备份并恢复到所选数据库'],
  ['tasks', '任务中心', ListChecks, '任务管理', '运行进度、执行记录与已保存的配置']
]
  .filter(([mode]) => !isMock || ['transfer', 'data', 'schema', 'er', 'routine'].includes(mode))
  .map(([mode, label, icon, group, description]) => ({ mode, label, icon, group, description }))

export const toolName = (mode) =>
  toolboxItems.find((t) => t.mode === mode)?.label ||
  { dataSync: '数据同步', schemaSync: '结构同步' }[mode] ||
  '工具'
