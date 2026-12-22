// Keep demo rows in the same ephemeral SQLite database as the other sample tables.
export function seedOrders(db) {
  const names = [
    '林夏',
    '周宁',
    '陈宇',
    '李明',
    '王悦',
    '张强',
    '刘洋',
    '赵敏',
    '孙浩',
    '郑凯',
    '黄磊',
    '高翔',
    '何静',
    '徐晨',
    '许诺',
    '郭亮',
    '罗茜',
    '马超'
  ]
  const amounts = [
    1280, 356, 2560, 980, 420, 7560, 1980, 356, 3200, 1050, 680, 2980, 1360, 499, 5600, 880, 1280, 2450
  ]
  const times = [
    '10:32',
    '09:18',
    '17:46',
    '15:03',
    '11:27',
    '20:11',
    '16:37',
    '14:09',
    '19:55',
    '15:21',
    '11:08',
    '18:44',
    '13:27',
    '10:02',
    '20:19',
    '16:07',
    '11:53',
    '18:36'
  ]
  db.run(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, role TEXT);
    INSERT INTO users VALUES (1,'林夏','管理员'), (2,'周宁','编辑');
    CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price REAL);
    INSERT INTO products VALUES (1,'显示器',1280), (2,'键盘',356), (3,'扩展坞',420);
    CREATE TABLE orders (
      id INT PRIMARY KEY NOT NULL, order_no TEXT UNIQUE NOT NULL, customer TEXT,
      amount REAL, status TEXT, created_at TEXT
    );
  `)
  names.forEach((name, i) => db.run('INSERT INTO customers VALUES (?,?)', [i + 1, name]))
  const insert = db.prepare('INSERT INTO orders VALUES (?,?,?,?,?,?)')
  try {
    for (let i = 0; i < 128; i++) {
      const id = 10428 - i,
        index = i % names.length
      const date = new Date(Date.UTC(2026, 11, 16 - Math.floor((i + 1) / 3))).toISOString().slice(0, 10)
      const status = [2, 6, 11, 14].includes(index) ? '处理中' : [4, 9, 17].includes(index) ? '待付款' : '已完成'
      insert.run([id, 'NX-' + id, names[index], amounts[index], status, date + ' ' + times[index]])
    }
  } finally {
    insert.free()
  }
}
