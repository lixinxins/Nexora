import { backend } from '@/services/backend'
import { getProcessor } from 'bytemd'
import gfm from '@bytemd/plugin-gfm'
import highlight from '@bytemd/plugin-highlight'
export const MARKDOWN_PLUGINS = [
  gfm({
    locale: {
      strike: '删除线',
      strikeText: '删除文本',
      task: '任务列表',
      taskText: '待办事项',
      table: '表格',
      tableHeading: '标题'
    }
  }),
  highlight()
]
export const sanitizeMarkdown = (schema) => ({
  ...schema,
  protocols: { ...schema.protocols, src: [...(schema.protocols?.src || []), 'data'] }
})
export function extractHeadings(content) {
  const tree = getProcessor({ plugins: MARKDOWN_PLUGINS }).parse(content)
  const headings = []
  const text = (node) => node.value || node.alt || node.children?.map(text).join('') || ''
  const visit = (node) => {
    if (node.type === 'heading')
      headings.push({ text: text(node), level: node.depth || 1, line: (node.position?.start.line || 1) - 1 })
    node.children?.forEach(visit)
  }
  visit(tree)
  return headings
}
export function findMarkdownMatches(content, query, caseSensitive) {
  if (!query) return []
  // Match on the original text: lowercasing Unicode can change its length.
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return [...content.matchAll(new RegExp(literal, caseSensitive ? 'gu' : 'giu'))].map((match) => ({
    from: match.index,
    to: match.index + match[0].length
  }))
}
export function documentStats(content) {
  const words = content.match(/[\u3400-\u9fff]|[\p{L}\p{N}]+/gu)?.length || 0
  return {
    words,
    characters: [...content.replace(/\s/g, '')].length,
    lines: content.split('\n').length,
    minutes: Math.max(1, Math.ceil(words / 400))
  }
}
export const DOCUMENT_TEMPLATES = [
  ...Object.entries({
    部署手册: ['环境要求', '配置与依赖', '部署步骤', '健康检查', '回滚方案'],
    数据库设计: ['数据库与 Schema', '实体关系', '字段定义', '索引与约束', '变更脚本'],
    巡检记录: ['巡检范围', '服务状态', '资源使用', '告警与处理', '下次复查'],
    故障复盘: ['影响范围', '时间线', '根因分析', '恢复过程', '预防措施'],
    发布计划: ['版本与负责人', '变更范围', '发布窗口', '验证清单', '回滚条件'],
    需求文档: ['背景', '用户场景', '功能范围', '验收标准'],
    周报: ['本周进展', '待处理问题', '下周计划']
  }).map(([name, items]) => ({
    name,
    description: items.slice(0, 2).join(' · '),
    content: '# ' + name + '\n\n' + items.map((v) => '## ' + v + '\n\n').join('')
  })),
  {
    name: '项目说明',
    description: 'README · 目标、安装与使用',
    content:
      '# 项目名称\n\n> 用一句话说明这个项目的价值。\n\n## 项目介绍\n\n介绍项目背景、目标与适用场景。\n\n## 快速开始\n\n```bash\n# 安装依赖\nnpm install\n\n# 启动项目\nnpm run dev\n```\n\n## 功能清单\n\n- [x] 已完成的功能\n- [ ] 计划中的功能\n\n## 配置说明\n\n| 配置项 | 默认值 | 说明 |\n| --- | --- | --- |\n| PORT | 3000 | 服务端口 |\n\n## 目录结构\n\n```text\nsrc/\n├── components/\n└── services/\n```\n\n## 常见问题\n\n在这里记录使用过程中遇到的问题与解决方法。\n'
  },
  {
    name: '会议纪要',
    description: '讨论、决策与待办事项',
    content:
      '# 会议纪要\n\n**时间：** \n**参会人：** \n**主题：** \n\n## 议题\n\n1. \n2. \n\n## 讨论记录\n\n### 议题一\n\n记录讨论要点。\n\n## 决策\n\n- \n\n## 待办事项\n\n| 事项 | 负责人 | 截止时间 | 状态 |\n| --- | --- | --- | --- |\n|  |  |  | 待处理 |\n\n## 下次跟进\n\n- [ ] 确认进展\n'
  },
  {
    name: '接口文档',
    description: '请求参数、响应与错误码',
    content:
      '# 接口文档\n\n## 基本信息\n\n| 项目 | 内容 |\n| --- | --- |\n| 请求方法 | GET |\n| 请求地址 | /api/items |\n| 认证方式 | Bearer Token |\n\n## 请求参数\n\n| 参数 | 类型 | 必填 | 说明 |\n| --- | --- | --- | --- |\n| page | integer | 否 | 页码，从 1 开始 |\n\n## 请求示例\n\n```http\nGET /api/items?page=1\nAuthorization: Bearer <token>\n```\n\n## 响应示例\n\n```json\n{\n  \"success\": true,\n  \"data\": []\n}\n```\n\n## 错误码\n\n| 状态码 | 说明 | 处理建议 |\n| --- | --- | --- |\n| 401 | 未认证 | 检查访问凭证 |\n'
  },
  {
    name: '工作记录',
    description: '每日进展、问题与计划',
    content:
      '# 工作记录\n\n## 今日完成\n\n- [ ] 工作事项一\n- [ ] 工作事项二\n\n## 问题与处理\n\n| 问题 | 原因 | 处理结果 |\n| --- | --- | --- |\n|  |  |  |\n\n## 明日计划\n\n1. \n2. \n\n## 备注\n\n记录相关链接、命令和说明。\n'
  },
  {
    name: '更新日志',
    description: '版本变更与发布说明',
    content:
      '# 更新日志\n\n## 待发布\n\n### 新增\n\n- \n\n### 改进\n\n- \n\n### 修复\n\n- \n\n---\n\n## v1.0.0\n\n首次发布。\n'
  }
]
export const EXPORT_STYLES =
  'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;color:#222;font-size:11pt;line-height:1.7;max-width:840px;margin:32px auto;padding:0 24px;overflow-wrap:anywhere}h1,h2,h3,h4,h5,h6{line-height:1.3;page-break-after:avoid;margin-top:1.4em}h1{font-size:26pt}h2{font-size:20pt;border-bottom:1px solid #ddd;padding-bottom:6px}h3{font-size:15pt}pre,blockquote{background:#f6f8fa;padding:12px 16px;border-radius:5px}pre{white-space:pre-wrap;overflow-wrap:anywhere}code{font-family:Consolas,monospace;font-size:.9em}blockquote{border-left:3px solid #6366f1;margin-left:0}table{border-collapse:collapse;width:100%}th,td{border:1px solid #d0d7de;padding:8px;text-align:left}th{background:#f6f8fa}thead{display:table-header-group}tr,img{page-break-inside:avoid}img{max-width:100%;height:auto}a{color:#4f46e5}hr{border:0;border-top:1px solid #ddd}input[type=checkbox]{margin-right:6px}pre .hljs-keyword,pre .hljs-selector-tag{color:#a626a4}pre .hljs-string{color:#22863a}@media print{body{margin:0;max-width:none;padding:0}a{text-decoration:none}}'
export async function renderDocumentHtml(title, content, filePath) {
  const html = getProcessor({ plugins: MARKDOWN_PLUGINS, sanitize: sanitizeMarkdown })
    .processSync(content)
    .toString()
  const template = document.createElement('template')
  template.innerHTML = html
  if (filePath && backend.markdown) {
    await Promise.all(
      [...template.content.querySelectorAll('img')].map(async (img) => {
        const source = img.getAttribute('src') || ''
        if (source && !/^(?:[a-z]+:|\/\/|#)/i.test(source)) {
          const url = await backend.markdown.readImage(filePath, source)
          if (url) img.src = url
        }
      })
    )
  }
  const escaped = title.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
  )
  return (
    '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: https: http:; style-src \'unsafe-inline\';"><title>' +
    escaped +
    '</title><style>' +
    EXPORT_STYLES +
    '</style></head><body>' +
    template.innerHTML +
    '</body></html>'
  )
}
