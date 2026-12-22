/** 13 个引擎的能力声明（Oracle / Elasticsearch 规划中，未实现适配器） */
export const engineCapabilities = {
  mysql: {
    schemas: false,
    objectTypes: [
      'tables',
      'views',
      'functions',
      'procedures',
      'triggers',
      'indexes',
      'foreignKeys',
      'checkConstraints'
    ],
    maintenance: ['check', 'optimize', 'analyze'],
    supportsRenameDatabase: true,
    supportsDropDatabase: true,
    supportsProcessList: true,
    quoteChar: '`',
    displayName: 'MySQL'
  },
  mariadb: {
    schemas: false,
    objectTypes: [
      'tables',
      'views',
      'functions',
      'procedures',
      'triggers',
      'indexes',
      'foreignKeys',
      'checkConstraints',
      'events'
    ],
    maintenance: ['check', 'optimize', 'analyze'],
    supportsRenameDatabase: true,
    supportsDropDatabase: true,
    supportsProcessList: true,
    quoteChar: '`',
    displayName: 'MariaDB'
  },
  postgresql: {
    schemas: true,
    objectTypes: [
      'tables',
      'views',
      'functions',
      'procedures',
      'sequences',
      'extensions',
      'types',
      'domains',
      'triggers',
      'indexes',
      'foreignKeys',
      'checkConstraints',
      'policies',
      'materializedViews',
      'foreignTables'
    ],
    maintenance: ['vacuum', 'analyze', 'reindex'],
    supportsRenameDatabase: false,
    supportsDropDatabase: true,
    supportsProcessList: true,
    quoteChar: '"',
    displayName: 'PostgreSQL'
  },
  sqlite: {
    schemas: false,
    objectTypes: ['tables', 'views', 'triggers', 'indexes'],
    maintenance: [],
    supportsRenameDatabase: false,
    supportsDropDatabase: false,
    supportsProcessList: false,
    quoteChar: '"',
    displayName: 'SQLite'
  },
  'sql server': {
    schemas: true,
    objectTypes: [
      'tables',
      'views',
      'functions',
      'procedures',
      'triggers',
      'indexes',
      'foreignKeys',
      'checkConstraints',
      'synonyms'
    ],
    maintenance: [],
    supportsRenameDatabase: true,
    supportsDropDatabase: true,
    supportsProcessList: true,
    quoteChar: '[',
    displayName: 'SQL Server'
  },
  tidb: {
    schemas: false,
    objectTypes: ['tables', 'views', 'triggers', 'indexes', 'foreignKeys', 'checkConstraints'],
    maintenance: ['check', 'optimize', 'analyze'],
    supportsRenameDatabase: true,
    supportsDropDatabase: true,
    supportsProcessList: true,
    quoteChar: '`',
    displayName: 'TiDB'
  },
  clickhouse: {
    schemas: false,
    objectTypes: ['tables', 'views', 'functions', 'indexes', 'checkConstraints', 'dictionaries'],
    maintenance: [],
    supportsRenameDatabase: false,
    supportsDropDatabase: true,
    supportsProcessList: true,
    quoteChar: '`',
    displayName: 'ClickHouse'
  },
  mongodb: {
    schemas: false,
    objectTypes: ['tables', 'views', 'indexes'],
    maintenance: [],
    supportsRenameDatabase: false,
    supportsDropDatabase: true,
    supportsProcessList: true,
    quoteChar: '"',
    displayName: 'MongoDB'
  },
  redis: {
    schemas: false,
    objectTypes: [],
    maintenance: [],
    supportsRenameDatabase: false,
    supportsDropDatabase: false,
    supportsProcessList: false,
    quoteChar: '"',
    displayName: 'Redis'
  },
  duckdb: {
    schemas: false,
    objectTypes: ['tables', 'views', 'sequences', 'indexes', 'checkConstraints'],
    maintenance: [],
    supportsRenameDatabase: false,
    supportsDropDatabase: true,
    supportsProcessList: false,
    quoteChar: '"',
    displayName: 'DuckDB'
  },
  达梦: {
    schemas: true,
    objectTypes: [
      'tables',
      'views',
      'functions',
      'procedures',
      'sequences',
      'packages',
      'triggers',
      'indexes',
      'foreignKeys',
      'checkConstraints',
      'materializedViews'
    ],
    maintenance: [],
    supportsRenameDatabase: false,
    supportsDropDatabase: true,
    supportsProcessList: true,
    quoteChar: '"',
    displayName: '达梦'
  },
  人大金仓: {
    schemas: true,
    objectTypes: [
      'tables',
      'views',
      'functions',
      'sequences',
      'triggers',
      'indexes',
      'foreignKeys',
      'checkConstraints',
      'materializedViews'
    ],
    maintenance: [],
    supportsRenameDatabase: false,
    supportsDropDatabase: true,
    supportsProcessList: true,
    quoteChar: '"',
    displayName: '人大金仓'
  },
  ssh: {
    schemas: false,
    objectTypes: [],
    maintenance: [],
    supportsRenameDatabase: false,
    supportsDropDatabase: false,
    supportsProcessList: false,
    quoteChar: '"',
    displayName: 'SSH'
  },
  rdp: {
    schemas: false,
    objectTypes: [],
    maintenance: [],
    supportsRenameDatabase: false,
    supportsDropDatabase: false,
    supportsProcessList: false,
    quoteChar: '"',
    displayName: 'RDP'
  }
}
/** 获取引擎能力，未知引擎返回 null */
export function getEngineCapabilities(engine) {
  return engineCapabilities[engine.toLowerCase()] ?? null
}
/** 判断引擎是否支持某对象类型 */
export function engineSupportsObject(engine, objectType) {
  const caps = getEngineCapabilities(engine)
  return caps ? caps.objectTypes.includes(objectType) : false
}
/** 获取引擎的标识符引用符 */
export function getQuoteChar(engine) {
  return getEngineCapabilities(engine)?.quoteChar ?? '"'
}
/** MySQL-compatible engines share identifier quoting and literal escaping. */
export function isMysqlFamily(engine) {
  return ['mysql', 'mariadb', 'tidb'].includes(engine.toLowerCase())
}
/** Quote one identifier segment; callers must quote schema and table separately. */
export function quoteIdentifier(engine, identifier) {
  const quote = getQuoteChar(engine)
  const close = quote === '[' ? ']' : quote
  const value = engine.toLowerCase() === 'clickhouse' ? identifier.replaceAll('\\', '\\\\') : identifier
  return `${quote}${value.replaceAll(close, close + close)}${close}`
}
/** Render a string literal according to the engine's backslash and Unicode rules. */
export function quoteSqlString(engine, value) {
  const name = engine.toLowerCase()
  const postgres = name === 'postgresql' || name === '人大金仓'
  const escaped =
    isMysqlFamily(engine) || postgres || name === 'clickhouse' ? value.replaceAll('\\', '\\\\') : value
  const prefix = postgres ? 'E' : name === 'sql server' ? 'N' : ''
  return `${prefix}'${escaped.replaceAll("'", "''")}'`
}
/** SQL literals for copied/generated statements; runtime values should use parameters when possible. */
export function sqlLiteral(engine, value) {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('无法将非有限数值转换为 SQL 字面量')
    return String(value)
  }
  if (typeof value === 'bigint') return String(value)
  const name = engine.toLowerCase()
  if (typeof value === 'boolean') {
    return ['postgresql', '人大金仓', 'duckdb'].includes(name) ? (value ? 'TRUE' : 'FALSE') : value ? '1' : '0'
  }
  if (value instanceof Uint8Array) {
    const hex = Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('')
    if (name === 'sql server') return `0x${hex}`
    if (name === 'postgresql' || name === '人大金仓') return `decode('${hex}', 'hex')`
    if (name === 'duckdb') return `from_hex('${hex}')`
    if (name === '达梦' || name === 'oracle') return `HEXTORAW('${hex}')`
    return `X'${hex}'`
  }
  return quoteSqlString(engine, value instanceof Date ? value.toISOString() : String(value))
}
/** Compare a column to a known value, including NULL, using portable SQL. */
export function nullSafeCondition(engine, column, value) {
  const identifier = quoteIdentifier(engine, column)
  return value === null || value === undefined
    ? `${identifier} IS NULL`
    : `${identifier} = ${sqlLiteral(engine, value)}`
}
/** 生成全限定名称；分别转义每个名称段，包括 SQL Server 的闭括号。 */
export function qualifiedName(engine, parts) {
  return [parts.database, parts.schema, parts.name]
    .filter((part) => part !== undefined && part !== '')
    .map((part) => quoteIdentifier(engine, part))
    .join('.')
}
/** Resolve a table within the selected database, with explicit engine schema defaults. */
export function tableReference(engine, database, table, schemaName, username) {
  const defaults = {
    postgresql: 'public',
    人大金仓: 'public',
    'sql server': 'dbo',
    duckdb: database || 'main',
    达梦: database || username || 'SYSDBA'
  }
  const schema = defaults[engine.toLowerCase()]
  return qualifiedName(engine, {
    database: isMysqlFamily(engine) || engine.toLowerCase() === 'clickhouse' ? database : undefined,
    schema: schema ? schemaName || schema : undefined,
    name: table
  })
}
