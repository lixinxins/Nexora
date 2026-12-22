import { designerApi } from './designer.js'
import { tableBrowser } from './table-browser.js'
import { sidebarApi } from './sidebar.js'
import { tableApi, describe, read, quote } from './tables.js'
import { seedOrders } from './orders.js'
import { stats } from './stats.js'

export function createDatabaseApi(SQL) {
  let nextId = 1
  const connections = new Map(),
    groups = new Map(),
    history = []
  // 只记录组名和稳定的成员标识，不持久化模拟数据库或连接凭据。
  const assignments = new Map()
  function restoreGroups(snapshot) {
    if (!Array.isArray(snapshot?.groups) || !Array.isArray(snapshot?.assignments)) return
    for (const g of snapshot.groups) {
      if (
        !Number.isSafeInteger(g?.id) ||
        g.id < 1 ||
        !['database', 'ssh'].includes(g.category) ||
        typeof g.name !== 'string' ||
        !g.name.trim()
      )
        continue
      groups.set(g.id, { id: g.id, category: g.category, name: g.name })
      nextId = Math.max(nextId, g.id + 1)
    }
    for (const pair of snapshot.assignments) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && groups.has(pair[1]))
        assignments.set(pair[0], pair[1])
    }
    for (const c of connections.values()) {
      const id = assignments.get(c.queryNamespace)
      if (groups.get(id)?.category === categoryOf(c.engine)) c.groupId = id
    }
  }
  function snapshotGroups() {
    for (const c of connections.values()) {
      if (c.groupId != null) assignments.set(c.queryNamespace, c.groupId)
      else assignments.delete(c.queryNamespace)
    }
    for (const [key, id] of assignments) if (!groups.has(id)) assignments.delete(key)
    return { groups: [...groups.values()], assignments: [...assignments] }
  }
  const categoryOf = (engine) => (['SSH', 'RDP'].includes(engine) ? 'ssh' : 'database')
  function getGroup(id) {
    const group = groups.get(id)
    if (!group) throw Error('分组不存在')
    return group
  }
  function checkGroup(engine, id) {
    if (id != null && getGroup(id).category !== categoryOf(engine)) throw Error('连接类型与分组类型不匹配')
  }
  function groupName(value, category, except) {
    const name = value?.trim()
    if (!name) throw Error('请输入分组名称')
    if (name.length > 30) throw Error('分组名称不能超过 30 个字符')
    if (
      [...groups.values()].some(
        (g) => g.id !== except && g.category === category && g.name.toLowerCase() === name.toLowerCase()
      )
    )
      throw Error('分组名称已存在')
    return name
  }
  const lookup = (id) => {
    const c = connections.get(id)
    if (!c) throw Error('连接不存在')
    return c
  }
  const dbFor = (id, name) => {
    const c = lookup(id)
    if (!c.open) throw Error('请先打开连接')
    const db = c.dbs.get(name || c.defaultDatabase)
    if (!db) throw Error('找不到模拟数据库')
    return db
  }
  function snapshot({ dbs, ...c }) {
    return {
      ...c,
      connected: c.open,
      groupName: groups.get(c.groupId)?.name,
      databases: [...dbs].map(([name, db]) => describe(db, name))
    }
  }
  function add(
    {
      name,
      engine,
      username = '',
      host = '',
      port,
      defaultDatabase,
      groupId = null,
      color = '',
      environment = null
    },
    open = false
  ) {
    if (!name?.trim()) throw Error('请输入连接名称')
    name = name.trim()
    checkGroup(engine, groupId)
    const id = nextId++
    const dbs = new Map()
    const remote = ['SSH', 'RDP'].includes(engine)
    const database = remote ? '' : defaultDatabase || 'main'
    if (!remote) dbs.set(database, new SQL.Database())
    // 模拟连接的数字 ID 与查询历史共用计数器，重启后可能变化或复用。
    const baseKey = JSON.stringify([engine, name, host, port ?? null, username])
    let queryNamespace = baseKey
    let duplicate = 1
    while ([...connections.values()].some((c) => c.queryNamespace === queryNamespace)) {
      queryNamespace = baseKey + '#' + ++duplicate
    }
    const previousGroup = assignments.get(queryNamespace)
    if (groupId == null && groups.get(previousGroup)?.category === categoryOf(engine)) groupId = previousGroup
    connections.set(id, {
      id,
      queryNamespace,
      name,
      engine,
      username,
      host,
      port,
      defaultDatabase: database,
      groupId,
      color,
      environment,
      dbs,
      open
    })
    return { connectionId: id }
  }
  add(
    { name: 'Nexora 示例库', engine: 'SQLite', host: ':memory:', color: '#3976de', environment: 'development' },
    true
  )
  add({ name: '开发服务器', engine: 'SSH', host: 'demo.invalid', username: 'demo', port: 22 })
  add({ name: '远程桌面', engine: 'RDP', host: 'desktop.invalid', username: 'demo', port: 3389 })
  dbFor(1, 'main').run(`
 CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL, owner TEXT, status TEXT);
 INSERT INTO projects VALUES (1,'工作台','林夏','进行中'), (2,'文档中心','周宁','已完成'), (3,'终端管理','陈宇','待开始');
 CREATE TABLE tasks (id INTEGER PRIMARY KEY, project_id INTEGER REFERENCES projects(id), title TEXT, priority INTEGER);
 CREATE INDEX idx_tasks_priority ON tasks(priority);
 CREATE VIEW active_projects AS SELECT id, name, owner FROM projects WHERE status = '进行中';
 INSERT INTO tasks VALUES (1,1,'设计首页',1),(2,1,'验证连接',2),(3,2,'预览文档',1),(4,3,'新建会话',2);
 `)
  seedOrders(dbFor(1, 'main'))
  lookup(1).previewTable = 'orders'
  function record(id, name, sql, success, days) {
    const now = new Date()
    const cutoff = now.getTime() - days * 86400000
    while (days && history.length && history.at(-1).createdAt <= cutoff) history.pop()
    if (!days) return
    history.unshift({
      createdAt: now.getTime(),
      id: nextId++,
      connectionId: id,
      connectionName: lookup(id).name,
      databaseName: name,
      title: sql.slice(0, 60),
      sql,
      time: now.toLocaleTimeString(),
      date: now.toDateString(),
      success
    })
  }
  function execute(id, name, sql, limit = 5000, historyDays = 30) {
    const start = Date.now(),
      db = dbFor(id, name)
    const results = []
    let error
    try {
      for (const stmt of db.iterateStatements(sql)) {
        const columns = stmt.getColumnNames(),
          rows = []
        let truncated = false
        while (stmt.step()) {
          if (rows.length >= limit) {
            truncated = true
            break
          }
          rows.push(stmt.getAsObject())
        }
        const affectedRows = columns.length ? rows.length : db.getRowsModified()
        results.push({
          index: results.length + 1,
          sql: stmt.getSQL(),
          success: true,
          message: '执行成功',
          columns: columns.length ? columns : undefined,
          rows: columns.length ? rows : undefined,
          affectedRows,
          durationMs: Date.now() - start,
          truncated
        })
      }
      if (!results.length) throw Error('请输入有效 SQL')
    } catch (e) {
      error = e.message
      results.push({
        index: results.length + 1,
        sql,
        success: false,
        message: error,
        durationMs: Date.now() - start
      })
    }
    const now = new Date()
    record(id, name, sql, !error, historyDays)
    return {
      ...results.at(-1),
      startTime: new Date(start).toISOString(),
      endTime: now.toISOString(),
      durationMs: Date.now() - start,
      queryCount: results.length,
      errorCount: error ? 1 : 0,
      successCount: results.length - (error ? 1 : 0),
      statementResults: results
    }
  }
  execute(1, 'main', 'SELECT * FROM projects;')
  const list = () => Array.from(connections.values(), snapshot)
  const tables = { ...tableApi(dbFor), ...tableBrowser(dbFor, lookup), ...designerApi(dbFor, lookup) }
  const test = () => ({ message: '模拟测试通过，未访问真实服务器' })
  return {
    restoreGroups,
    snapshotGroups,
    sidebar: sidebarApi(dbFor, lookup),
    workspace: { getStats: (range) => stats(list(), history, range) },
    connections: {
      list,
      getOne: (id) => (connections.has(id) ? snapshot(lookup(id)) : null),
      readDatabaseDetail: (id, name) => describe(dbFor(id, name), name),
      importConfig({ connections: items }) {
        if (!items?.every((i) => typeof i?.name === 'string' && i.name.trim() && typeof i.engine === 'string'))
          throw Error('无效的连接配置')
        for (const i of items) {
          const category = categoryOf(i.engine)
          let groupId = null
          if (i.groupName) {
            const name = i.groupName.trim()
            groupId = [...groups.values()].find(
              (g) => g.name.toLowerCase() === name.toLowerCase() && g.category === category
            )?.id
            if (!groupId) {
              groupId = nextId++
              groups.set(groupId, { id: groupId, name: groupName(name, category), category })
            }
          }
          add({ ...i, groupId })
        }
        return { message: '已导入 ' + items.length + ' 个模拟连接' }
      },
      create: (i) => add(i),
      test,
      testUpdate: test,
      update(i) {
        const c = lookup(i.id)
        if ('groupId' in i) checkGroup(c.engine, i.groupId)
        for (const key of ['name', 'username', 'host', 'port', 'groupId', 'color', 'environment'])
          if (key in i) c[key] = i[key]
        if (i.defaultDatabase && c.dbs.size) {
          if (!c.dbs.has(i.defaultDatabase)) c.dbs.set(i.defaultDatabase, new SQL.Database())
          c.defaultDatabase = i.defaultDatabase
        }
        return { connectionId: i.id }
      },
      duplicate(id) {
        const c = lookup(id)
        return add({ ...c, name: c.name + ' 副本' })
      },
      open(id) {
        lookup(id).open = true
      },
      close(id) {
        lookup(id).open = false
      },
      delete(id) {
        assignments.delete(lookup(id).queryNamespace)
        for (const db of lookup(id).dbs.values()) db.close()
        connections.delete(id)
        for (let n = history.length - 1; n >= 0; n--) if (history[n].connectionId === id) history.splice(n, 1)
      },
      updateColor(id, color) {
        lookup(id).color = color
      },
      updateEnvironment(id, env) {
        lookup(id).environment = env
      },
      updateSortOrders(orders) {
        for (const { id, sortOrder } of orders) lookup(id).sortOrder = sortOrder
        const sorted = [...connections.values()].sort(
          (a, b) => (a.sortOrder ?? Infinity) - (b.sortOrder ?? Infinity)
        )
        connections.clear()
        for (const c of sorted) connections.set(c.id, c)
      },
      listGroups: () =>
        Array.from(groups.values(), (g) => ({
          ...g,
          connectionCount: [...connections.values()].filter((c) => c.groupId === g.id).length
        })),
      createGroup(name, category = 'database') {
        if (!['database', 'ssh'].includes(category)) throw Error('连接类型与分组类型不匹配')
        const normalized = groupName(name, category)
        const id = nextId++
        groups.set(id, { id, name: normalized, category })
        return { groupId: id }
      },
      renameGroup(id, name) {
        const group = getGroup(id)
        group.name = groupName(name, group.category, id)
      },
      deleteGroup(id) {
        if (!groups.delete(id)) throw Error('分组不存在')
        for (const c of connections.values()) if (c.groupId === id) c.groupId = null
      },
      setGroup(id, groupId) {
        const connection = lookup(id)
        checkGroup(connection.engine, groupId)
        connection.groupId = groupId
      },
      updateGroupMembers(id, added, removed) {
        getGroup(id)
        // 先校验全部变动，避免某条连接失效时只移动了一部分。
        const incoming = added.map(lookup),
          outgoing = removed.map(lookup)
        for (const c of incoming) checkGroup(c.engine, id)
        if (outgoing.some((c) => c.groupId !== id || incoming.includes(c)))
          throw Error('连接分组已变化，请重新打开分组管理')
        for (const c of incoming) c.groupId = id
        for (const c of outgoing) c.groupId = null
      },
      getProcessList() {
        return { processes: [] }
      }
    },
    queries: {
      execute,
      record,
      history(id, days, { page = 1, pageSize = 10, keyword = '', beforeId = Infinity } = {}) {
        const size = [10, 20, 50].includes(pageSize) ? pageSize : 10
        const offset = (Math.max(1, Math.trunc(page) || 1) - 1) * size
        const cutoff = Date.now() - days * 86400000
        const search = keyword.trim().toLowerCase()
        const items = []
        let total = 0
        // 翻页时沿用首次读取的记录上界，避免新记录插入后重复展示上一页的末行。
        const upper = Math.min(beforeId, history[0]?.id ?? 0)
        for (const entry of history) {
          if (entry.createdAt <= cutoff) break
          if (entry.id > upper || entry.connectionId !== id) continue
          if (
            search &&
            !entry.sql.toLowerCase().includes(search) &&
            !(entry.databaseName || '默认库').toLowerCase().includes(search)
          )
            continue
          if (total >= offset && items.length < size) items.push(entry)
          total++
        }
        return { items, total, beforeId: upper }
      },
      snapshot(id, name) {
        return dbFor(id, name).export()
      },
      publish(id, name, original, bytes) {
        // Compare and replace in a single worker turn. Other tabs may have committed meanwhile.
        const db = dbFor(id, name)
        const live = db.export()
        if (live.length !== original.length || live.some((v, i) => v !== original[i]))
          throw Error('数据库已被其他操作修改，未覆盖新数据。请回滚后刷新再试。')
        const c = lookup(id)
        c.dbs.set(name || c.defaultDatabase, new SQL.Database(bytes))
        db.close()
      },
      updateRow: tables.updateRow,
      clearHistory: () => {
        history.length = 0
      }
    },
    tables,
    databases: {
      listCharsets: () => ({
        charsets: [
          {
            name: 'utf8mb4',
            description: 'UTF-8',
            defaultCollation: 'utf8mb4_general_ci',
            collations: ['utf8mb4_general_ci']
          }
        ]
      }),
      create({ connectionId, name }) {
        const c = lookup(connectionId)
        if (c.dbs.has(name)) throw Error('数据库已存在')
        c.dbs.set(name, new SQL.Database())
        c.defaultDatabase ||= name
      },
      update({ connectionId: id, currentName, name }) {
        const c = lookup(id),
          db = dbFor(id, currentName)
        if (name !== currentName && c.dbs.has(name)) throw Error('数据库已存在')
        c.dbs.delete(currentName)
        c.dbs.set(name, db)
        if (c.defaultDatabase === currentName) c.defaultDatabase = name
      },
      delete(id, name) {
        const c = lookup(id)
        dbFor(id, name).close()
        c.dbs.delete(name)
        if (c.defaultDatabase === name) c.defaultDatabase = c.dbs.keys().next().value || ''
      },
      previewExportSql(id, name, table, include, limit = 50) {
        const db = dbFor(id, name)
        const items = read(
          db,
          "SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite!_%' ESCAPE '!'"
        ).rows.filter((t) => !table || t.name === table)
        const sqlPreview = items
          .map((t) => {
            const lines = [t.sql + ';']
            if (include) {
              const cols = fieldsForExport(db, t.name)
              for (const row of read(db, 'SELECT ' + cols + ' FROM ' + quote(t.name) + ' LIMIT ?', [limit]).rows)
                lines.push('INSERT INTO ' + quote(t.name) + ' VALUES (' + Object.values(row).join(', ') + ');')
            }
            return lines.join('\n')
          })
          .join('\n\n')
        return { sqlPreview, tableCount: items.length }
      }
    }
  }
}
function fieldsForExport(db, name) {
  return read(db, 'SELECT name FROM pragma_table_info(?)', [name])
    .rows.map((c) => 'quote(' + quote(c.name) + ')')
    .join(',')
}
