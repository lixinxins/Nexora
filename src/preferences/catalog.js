// 每项的初始值、可选范围和所属页面同时用于渲染、导入校验和分组重置。
const group = (title, fields) => ({ title, fields })
const field = (key, label, initial, options, hint) => ({ key, label, initial, options, hint })
const number = (key, label, initial, min, max, unit, hint) => ({ key, label, initial, min, max, unit, hint })

const action = (id, label, button, hint) => ({ id, label, button, hint })
const locked = (label, hint, status = '始终开启') => ({ label, hint, status })
const shortcut = (key, label, initial) => ({ key, label, initial, shortcut: true })
const mono = [
  ['mono', '系统等宽字体'],
  ['Menlo', 'Menlo'],
  ['Consolas', 'Consolas'],
  ['Monaco', 'Monaco']
]
const offOn = [
  [0, '关闭'],
  [5, '5 秒'],
  [10, '10 秒'],
  [30, '30 秒']
]
const sections = [
  [
    'general',
    '常规',
    '基础设置',
    [
      group('启动与工作区', [
        field('language', '界面语言', 'zh-CN', [
          ['zh-CN', '简体中文'],
          ['en-US', 'English']
        ]),
        field('startup', '启动页面', 'welcome', [
          ['welcome', '欢迎页'],
          ['database', '数据库'],
          ['ssh', '远程连接'],
          ['doc', '文档'],
          ['toolbox', '工具箱']
        ]),
        field(
          'restoreTabs',
          '恢复上次打开的标签页',
          false,
          null,
          '恢复数据库、数据表和已保存的文档，不自动执行 SQL'
        ),
        field(
          'autoConnect',
          '自动连接上次使用的数据库',
          false,
          null,
          '仅限最近使用的数据库连接，不自动启动远程会话'
        ),
        number('recentLimit', '最近使用记录数量', 20, 1, 100, '条'),
        number('toastSeconds', '消息提示持续时间', 3, 1, 15, '秒')
      ]),
      group('标签页', [
        field('doubleClose', '双击关闭标签页', true, null, '固定的标签页不受影响'),
        field('newTabPosition', '新标签页打开位置', 'end', [
          ['end', '最右侧'],
          ['after', '当前标签右侧']
        ]),
        locked('未保存内容保护', '关闭有未提交修改的标签页前保留确认步骤')
      ])
    ]
  ],
  [
    'appearance',
    '外观',
    '基础设置',
    [
      group('主题与显示', [
        field('theme', '外观主题', 'light', [
          ['light', 'Nexora 浅色'],
          ['classic', 'Nexora 深色'],
          ['system', '跟随系统']
        ]),
        field('accent', '主题色', 'blue', [
          ['blue', 'Nexora 蓝'],
          ['teal', '青绿'],
          ['violet', '紫罗兰'],
          ['indigo', '靛蓝']
        ]),
        field(
          'scale',
          '界面缩放',
          100,
          [85, 90, 95, 100, 105, 110, 115, 120, 125].map((v) => [v, v + '%'])
        ),
        field('font', '界面字体', 'system', [
          ['system', '系统默认'],
          ['PingFang SC', '苹方'],
          ['Microsoft YaHei', '微软雅黑'],
          ['Arial', 'Arial']
        ]),
        number('uiSize', '界面字号', 14, 12, 18, 'px'),
        field('motion', '界面动画', true)
      ]),
      group('导航与布局', [
        field('density', '侧栏密度', 'comfortable', [
          ['comfortable', '舒适'],
          ['compact', '紧凑']
        ]),
        number('sidebarWidth', '侧栏宽度', 282, 220, 520, 'px', '实际宽度会根据窗口大小调整'),
        number('railIconSize', '导航图标大小', 24, 18, 30, 'px'),
        field('statusBar', '显示底部状态栏', true)
      ])
    ]
  ],
  [
    'shortcuts',
    '快捷键',
    '基础设置',
    [
      group('全局操作', [
        shortcut('keySearch', '全局搜索', 'Mod+k'),
        shortcut('keySettings', '打开设置', 'Mod+,'),
        shortcut('keyNew', '新建查询', 'Mod+n'),
        shortcut('keySidebar', '切换资源管理器', 'Mod+b'),
        shortcut('keyClose', '关闭当前标签页', 'Mod+w'),
        shortcut('keySave', '保存', 'Mod+s'),
        shortcut('keyRun', '执行 SQL', 'Mod+Enter')
      ])
    ]
  ],
  [
    'database',
    '数据库',
    '功能设置',
    [
      group('连接与缓存', [
        number('connectTimeout', '连接超时', 30, 1, 600, '秒'),
        number('queryTimeout', '查询超时', 60, 1, 3600, '秒', '查询编辑器每次执行的超时时间'),
        number('idleTimeout', '空闲自动断开', 0, 0, 1440, '分钟', '设为 0 表示不断开'),
        field('keepAlive', '保持连接', true),
        field('reconnect', '断线自动重连', false),
        number('metadataTTL', '表结构缓存时间', 60, 0, 3600, '秒', '设为 0 可关闭缓存')
      ]),
      group('数据库连接池', [
        number('poolGlobalMax', '全局池连接上限', 50, 2, 500, '个', '网络数据库共用此上限。独占会话、本地数据库、驱动监控和取消查询的控制连接不计入池内。'),
        number('poolMax', '单个连接配置上限', 10, 2, 100, '个', '同一连接下的所有数据库共用，实际数量受全局上限约束。'),
        number('poolWait', '等待可用连接', 10, 1, 120, '秒', '达到上限时等待归还的时间，建立网络连接使用连接超时设置。'),
        number('poolIdle', '空闲连接回收时间', 5, 1, 1440, '分钟'),
        number('poolLifetime', '连接最长使用时间', 30, 1, 1440, '分钟', '正在执行的操作不会中断，超期连接在归还后关闭。')
      ]),
      group('资源管理器', [
        field('sort', '连接列表排序', 'manual', [
          ['manual', '手动排序'],
          ['name', '按名称'],
          ['latency', '按延迟'],
          ['status', '按状态']
        ]),
        field('systemDatabases', '显示系统数据库', true),
        field('fieldComments', '显示字段注释', true),
        field('openTable', '双击数据表时', 'data', [
          ['data', '打开数据'],
          ['design', '设计表']
        ]),
        field('preloadTables', '连接后自动加载表结构', false)
      ])
    ]
  ],
  [
    'sql',
    'SQL 编辑器',
    '功能设置',
    [
      group('代码编辑', [
        field('sqlFont', '编辑器字体', 'mono', mono),
        number('sqlSize', '编辑器字号', 14, 10, 24, 'px'),
        field('sqlIndent', '缩进宽度', 4, [
          [2, '2 空格'],
          [4, '4 空格'],
          [8, '8 空格']
        ]),
        field('sqlLines', '显示行号', true),
        field('sqlComplete', '自动补全', true),
        field('sqlWrap', '自动换行', false),
        field('sqlUpper', '格式化时关键字大写', true),
        field('sqlBrackets', '括号匹配', true)
      ]),
      group('查询与历史', [
        number('sqlLimit', '查询每批加载行数', 1000, 1, 5000, '行', '每个结果集首次及后续加载的行数'),
        number(
          'historyDays',
          '执行历史保留时间',
          30,
          0,
          365,
          '天',
          '模拟数据库只在当前会话内保留历史，设为 0 不记录'
        ),
        field('sqlDraft', '自动保存本地 SQL 草稿', true, null, '本机最多保留 20 份草稿，恢复时不执行'),
        action('drafts', '本地 SQL 草稿', '查看草稿')
      ])
    ]
  ],
  [
    'grid',
    '数据表格',
    '功能设置',
    [
      group('数据展示', [
        field(
          'pageSize',
          '默认每页数量',
          100,
          [30, 50, 100, 200, 500].map((n) => [n, n + ' 行/页']),
          '新打开的数据表生效'
        ),
        field('rowHeight', '行高', 33, [
          [28, '紧凑 · 28 px'],
          [33, '标准 · 33 px'],
          [40, '宽松 · 40 px']
        ]),
        number('gridSize', '表格字号', 13, 11, 18, 'px'),
        field('rowNumbers', '显示行号', true),
        field('columnTypes', '显示字段类型', false),
        field('columnComments', '显示字段注释', false),
        field('striped', '隔行底色', false),
        field('nullDisplay', 'NULL 值显示', 'NULL', [
          ['NULL', 'NULL'],
          ['(null)', '(null)'],
          ['—', '—'],
          ['', '留空']
        ]),
        field('dateFormat', '日期时间格式', 'standard', [
          ['standard', 'YYYY-MM-DD HH:mm:ss'],
          ['slash', 'YYYY/MM/DD HH:mm:ss'],
          ['iso', 'ISO 8601']
        ]),
        field('autoWidth', '自动调整列宽', true),
        field('rememberWidths', '记住手动调整的列宽', true)
      ]),
      group('编辑与刷新', [
        field('editOnDoubleClick', '双击单元格编辑', true, null, '关闭后仍可用 Enter 或 F2 编辑'),
        field('refreshSeconds', '默认自动刷新间隔', 0, offOn, '仅对新打开的数据表生效'),
        field('copyHeader', '复制记录时包含列名', false),
        locked('删除记录前确认', '永久删除数据前显示确认窗口')
      ])
    ]
  ],
  [
    'remote',
    '远程连接',
    '功能设置',
    [
      group('SSH 终端', [
        field('terminalFont', '终端字体', 'mono', mono),
        number('terminalSize', '终端字号', 13, 9, 24, 'px'),
        field('terminalTheme', '终端配色', 'dark', [
          ['one','One Dark'], ['dracula','Dracula'], ['solar','Solarized Dark'], ['github','GitHub Dark'],
          ['dark', '深色'],
          ['light', '浅色']
        ]),
        field('cursor', '光标样式', 'bar', [
          ['bar', '竖线'],
          ['block', '方块'],
          ['underline', '下划线']
        ]),
        field('blink', '光标闪烁', true),
        number('scrollback', '终端滚动历史', 5000, 100, 50000, '行'),
        field('copySelection', '选中终端文本自动复制', false),
        field('rightPaste', '右键粘贴', false),
        field('serverInfo', '默认显示服务器信息', false),
        field('sshAlive', 'SSH 连接保活', true),
        field('sshReconnect', 'SSH 自动重连', false)
      ]),
      group('文件管理', [
        field('downloadDir', '默认下载目录', ''),
        field('hiddenFiles', '显示隐藏文件', false),
        number('concurrency', '文件传输并发数', 3, 1, 10, '个'),
        field('overwriteConfirm', '文件覆盖前确认', true),
        locked('删除文件前确认', '避免误删远程文件')
      ]),
      group('远程桌面', [
        field('rdpResolution', '默认分辨率', 'auto', [
            ['auto', '自动适配'],
            ['1280x720', '1280 × 720'],
            ['1920x1080', '1920 × 1080']
          ]),
        field(
            'rdpScale',
            '显示缩放',
            100,
            [75, 100, 125, 150].map((n) => [n, n + '%'])
          ),
        field('rdpClipboard', '剪贴板共享', false),
        field('rdpFullscreen', '默认全屏', false)
      ])
    ]
  ],
  [
    'docs',
    '文档',
    '功能设置',
    [
      group('Markdown 编辑器', [
        field('docMode', '默认编辑模式', 'split', [
          ['rich','所见即所得'],
          ['split', '分栏'],
          ['edit', '编辑'],
          ['preview', '阅读']
        ]),
        field('docFont', '文档字体', 'system', [['system', '系统默认'], ...mono]),
        number('docSize', '文档字号', 14, 10, 28, 'px'),
        field('docWrap', '自动换行', true),
        field('docOutline', '默认显示目录大纲', true)
      ]),
      group('保存与版本', [
        field('docDir', '默认文档存储目录', ''),
        field('imageDir', '图片默认存储位置', ''),
        field('autoSaveFiles', '自动保存到原文件', false, null, '本地草稿仍由编辑器自动保留'),
        number('autoSaveInterval', '文件自动保存间隔', 30, 5, 600, '秒'),
        number('docVersions', '文档历史版本', 20, 1, 100, '个', '下次生成版本时生效')
      ])
    ]
  ],
  [
    'tools',
    '工具箱',
    '功能设置',
    [
      group('数据传输与对比', [
        number('batchSize', '每批传输记录数', 1000, 1, 10000, '行'),
        field(
          'transferWrite',
          '仅数据模式默认写入方式',
          'replace',
          [
            ['append', '追加数据'],
            ['replace', '清空后写入']
          ],
          '结构和数据模式会删除并重建同名目标表，执行前需确认'
        ),
        field('transferError', '传输发生错误时', 'pause', [
          ['pause', '暂停并等待处理'],
          ['stop', '停止传输']
        ]),
        number('compareLimit', '每张表对比行数上限', 5000, 1, 50000, '行')
      ]),
      group('表格导出', [
        field('exportFormat', '默认导出格式', 'csv', [
          ['csv', 'CSV'],
          ['json', 'JSON']
        ]),
        field('csvEncoding', 'CSV 编码', 'utf8', [
          ['utf8', 'UTF-8'],
          ['bom', 'UTF-8 BOM']
        ]),
        field('delimiter', 'CSV 分隔符', ',', [
          [',', '逗号'],
          [';', '分号'],
          ['\t', '制表符']
        ]),
        field('csvHeader', 'CSV 包含表头', true)
      ])
    ]
  ],
  [
    'security',
    '安全与隐私',
    '系统设置',
    [
      group('操作保护', [
        field('riskGuard', '高风险 SQL 执行确认', true, null, '生产环境始终需要确认'),
        locked('生产环境标识', '在连接列表中突出显示生产环境'),
        locked('删除数据库、表前确认', '删除结构和数据前显示确认窗口'),
        locked('清空目标表前确认', '数据传输时需要额外勾选确认')
      ]),
      group('访问与隐私', [
        locked('主密码保护', '当前模拟环境不提供密码保护', '未接入'),
        locked('应用闲置自动锁定', '接入身份验证后可用', '未接入'),
        locked('敏感字段脱敏', '当前不会自动隐藏敏感数据', '未接入'),
        action('recent', '最近使用记录', '清除记录', '移除最近使用的连接记录'),
        action('history', 'SQL 执行历史', '清除历史', '清除当前模拟数据库的 SQL 历史')
      ])
    ]
  ],
  [
    'data',
    '数据管理',
    '系统设置',
    [
      group('连接管理', [
        action('groups', '连接分组', '管理分组'),
        action('importConnections', '导入连接', '导入'),
        action('exportConnections', '导出连接', '导出')
      ]),
      group('偏好备份与恢复', [
        locked('数据存储位置', '应用偏好和 SQL 草稿保存在这台设备上，模拟数据库仅在当前会话中保留', '本机存储'),
        action('export', '导出应用偏好', '导出 JSON', '不包含密码、连接、文档或 SQL 草稿'),
        action('import', '导入应用偏好', '选择文件', '从 Nexora 偏好备份恢复'),
        action('cache', '查询和表结构缓存', '清理缓存', '仅清理内存中的请求缓存'),
        action('reset', '恢复全部默认设置', '恢复默认', '保留连接、文档和历史记录')
      ])
    ]
  ],
  [
    'about',
    '关于 Nexora',
    '系统设置',
    [
      group('版本与支持', [
        field('updateUrl','更新清单地址','',null,'HTTPS 地址，清单须包含 version 字段'),
        action('update', '检查更新', '检查更新', '仅检查版本，不自动下载安装'),
        action('notes', '更新日志', '查看详情'),
        action('license', '开源许可', '查看许可'),
        action('feedback', '问题反馈', '查看联系方式')
      ])
    ]
  ]
]

export const pages = sections.map(([id, label, category, groups]) => ({ id, label, category, groups }))
export const fields = pages
  .flatMap((page) => page.groups.flatMap((group) => group.fields))
  .filter((row) => row.key)
export const shortcuts = fields.filter((item) => item.shortcut)
export const defaults = Object.fromEntries(fields.map(({ key, initial }) => [key, initial]))
export const connectionKeys = pages.find((page) => page.id === 'database').groups
  .filter(group => ['连接与缓存', '数据库连接池'].includes(group.title))
  .flatMap(group => group.fields.map(row => row.key))
  .filter(key => key !== 'poolGlobalMax')
