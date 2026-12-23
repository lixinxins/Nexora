// 同步驱动在 Tauri 的阻塞线程上运行。全局和每个连接配置共用一个配额锁，
// 建连、重置、探活及关闭套接字均在锁外执行。
use crate::*;
use engine::Db;
use std::sync::Condvar;
use std::time::{Duration, Instant};

pub(crate) type Handle = Arc<Lease>;

pub(crate) struct Lease {
    db: Option<Mutex<Db>>,
    permit: Option<Permit>,
}

pub(crate) fn standalone(db: Db) -> Handle {
    Arc::new(Lease {
        db: Some(Mutex::new(db)),
        permit: None,
    })
}

impl std::ops::Deref for Lease {
    type Target = Mutex<Db>;
    fn deref(&self) -> &Self::Target {
        self.db.as_ref().unwrap()
    }
}

pub(crate) struct Limits {
    pub(crate) max: usize,
    pub(crate) global: usize,
    wait: Duration,
    pub(crate) idle: Duration,
    pub(crate) lifetime: Duration,
}

impl Limits {
    pub(crate) fn read(opts: &Value) -> Self {
        let number =
            |key: &str, default, min, max| opts[key].as_u64().unwrap_or(default).clamp(min, max);
        Self {
            max: number("poolMax", 10, 2, 100) as usize,
            global: number("poolGlobalMax", 50, 2, 500) as usize,
            wait: Duration::from_secs(number("poolWait", 10, 1, 120)),
            idle: Duration::from_secs(number("poolIdle", 5, 1, 1440) * 60),
            lifetime: Duration::from_secs(number("poolLifetime", 30, 1, 1440) * 60),
        }
    }
}

enum Resource {
    Sql(Db),
    Driver(Box<drivers::Driver>),
}

struct Idle {
    id: i64,
    name: String,
    born: Instant,
    since: Instant,
    expires: Instant,
    db: Resource,
}

#[derive(Default)]
struct State {
    idle: Vec<Idle>,
    active: HashMap<i64, usize>,
    generation: HashMap<i64, u64>,
}

#[derive(Default)]
pub(crate) struct Pool {
    state: Mutex<State>,
    available: Condvar,
    reaper: std::sync::Once,
}

// 在建连前占位。建连失败、超时及异常退出时也归还配额。
struct Permit {
    pool: Arc<Pool>,
    id: i64,
    name: String,
    generation: u64,
    limits: Limits,
    born: Instant,
    ready: Option<Mutex<Resource>>,
}

impl Drop for Permit {
    fn drop(&mut self) {
        let Ok(mut state) = self.pool.state.lock() else {
            return;
        };
        let active = state.active.get_mut(&self.id).unwrap();
        *active -= 1;
        if *active == 0 {
            state.active.remove(&self.id);
        }
        if let Some(Ok(db)) = self.ready.take().map(Mutex::into_inner) {
            if state.generation.get(&self.id).copied().unwrap_or(0) == self.generation
                && self.born.elapsed() < self.limits.lifetime
            {
                let now = Instant::now();
                state.idle.push(Idle {
                    id: self.id,
                    name: std::mem::take(&mut self.name),
                    born: self.born,
                    since: now,
                    expires: (now + self.limits.idle).min(self.born + self.limits.lifetime),
                    db,
                });
            } else {
                drop(state);
                drop(db);
            }
        }
        self.pool.available.notify_all();
    }
}

fn reset(db: &mut Db, name: &str) -> Result<()> {
    match db {
        Db::My(c) => {
            // COM_RESET_CONNECTION 不保证恢复 USE 切换过的数据库。
            if name.is_empty() {
                c.change_user(mysql::ChangeUserOpts::DEFAULT)?;
            } else {
                c.reset()?;
                c.select_db(name)?;
            }
        }
        Db::Pg(c, _) => {
            c.batch_execute("ROLLBACK")?;
            c.batch_execute("DISCARD ALL")?;
        }
        Db::Lite(_) => unreachable!(),
    }
    Ok(())
}

impl Drop for Lease {
    fn drop(&mut self) {
        let Some(permit) = &mut self.permit else {
            return;
        };
        let Some(Ok(mut db)) = self.db.take().map(Mutex::into_inner) else {
            return;
        };
        if !std::thread::panicking()
            && permit.born.elapsed() < permit.limits.lifetime
            && reset(&mut db, &permit.name).is_ok()
        {
            permit.ready = Some(Mutex::new(Resource::Sql(db)));
        }
    }
}

impl Pool {
    pub fn generation(&self, id: i64) -> Result<u64> {
        Ok(lock(&self.state)?.generation.get(&id).copied().unwrap_or(0))
    }

    pub fn invalidate(&self, id: i64) -> Result<()> {
        let mut state = lock(&self.state)?;
        *state.generation.entry(id).or_default() += 1;
        let stale = state
            .idle
            .extract_if(.., |e| e.id == id)
            .collect::<Vec<_>>();
        drop(state);
        self.available.notify_all();
        drop(stale);
        Ok(())
    }

    fn reap(&self) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let now = Instant::now();
        let stale = state
            .idle
            .extract_if(.., |e| now >= e.expires)
            .collect::<Vec<_>>();
        drop(state);
        drop(stale);
    }

    fn reserve(
        self: &Arc<Self>,
        id: i64,
        name: &str,
        generation: u64,
        limits: Limits,
    ) -> Result<Permit> {
        self.reaper.call_once(|| {
            let weak = Arc::downgrade(self);
            std::thread::spawn(move || {
                loop {
                    std::thread::sleep(Duration::from_secs(15));
                    let Some(pool) = weak.upgrade() else { break };
                    pool.reap();
                }
            });
        });
        let deadline = Instant::now() + limits.wait;
        let mut state = lock(&self.state)?;
        loop {
            ensure!(
                state.generation.get(&id).copied().unwrap_or(0) == generation,
                "连接已变更，请重新执行"
            );
            let now = Instant::now();
            ensure!(
                now < deadline,
                "等待数据库连接池超时，请稍后重试或调整池大小"
            );
            let active = state.active.get(&id).copied().unwrap_or(0);
            let total = state.active.values().sum::<usize>();
            if active >= limits.max || total >= limits.global {
                (state, _) = self
                    .available
                    .wait_timeout(state, deadline - now)
                    .map_err(|_| anyhow::anyhow!("连接池状态异常"))?;
                continue;
            }
            let same = |e: &Idle| e.id == id;
            let local = active + state.idle.iter().filter(|e| same(e)).count();
            let count = total + state.idle.len();
            let reusable = state.idle.iter().rposition(|e| {
                same(e)
                    && e.name == name
                    && now < e.expires
                    && now - e.born < limits.lifetime
                    && now - e.since < limits.idle
            });
            // 其他库的空闲连接不能占满配额。先回收最早归还的连接。
            if local > limits.max
                || count > limits.global
                || (reusable.is_none() && (local == limits.max || count == limits.global))
            {
                let n = if local >= limits.max {
                    state.idle.iter().position(same).unwrap()
                } else {
                    0
                };
                let old = state.idle.remove(n);
                drop(state);
                drop(old);
                state = lock(&self.state)?;
                continue;
            }
            let entry = reusable.map(|n| state.idle.remove(n));
            *state.active.entry(id).or_default() += 1;
            return Ok(Permit {
                pool: self.clone(),
                id,
                name: name.to_owned(),
                generation,
                limits,
                born: entry.as_ref().map_or(now, |e| e.born),
                ready: entry.map(|e| Mutex::new(e.db)),
            });
        }
    }

    // 网络驱动与关系型驱动共享配额。一次操作独占一个驱动，失败后丢弃，
    // 不重放可能已经执行的用户命令。
    pub fn with_driver(
        self: &Arc<Self>,
        id: i64,
        name: &str,
        generation: u64,
        opts: &Value,
        create: impl FnOnce() -> Result<drivers::Driver>,
        run: impl FnOnce(&mut drivers::Driver) -> Result<Value>,
    ) -> Result<Value> {
        let mut permit = self.reserve(id, name, generation, Limits::read(opts))?;
        let mut slot = permit.ready.take().and_then(|r| r.into_inner().ok());
        let healthy = match &mut slot {
            Some(Resource::Driver(driver)) => driver.healthy(opts),
            _ => false,
        };
        let mut driver = match slot.filter(|_| healthy) {
            Some(Resource::Driver(driver)) => driver,
            _ => {
                permit.born = Instant::now();
                Box::new(create()?)
            }
        };
        ensure!(self.generation(id)? == generation, "连接已变更，请重新执行");
        let result = run(&mut driver)?;
        if result["success"] != false && driver.reusable() {
            permit.ready = Some(Mutex::new(Resource::Driver(driver)));
        }
        Ok(result)
    }

    pub fn checkout(
        self: &Arc<Self>,
        state: &Backend,
        id: i64,
        name: &str,
        generation: u64,
    ) -> Result<Handle> {
        let limits = Limits::read(&state.options(id)?);
        let mut permit = self.reserve(id, name, generation, limits)?;
        let mut idle = match permit.ready.take().and_then(|db| db.into_inner().ok()) {
            Some(Resource::Sql(db)) => Some(db),
            _ => None,
        };
        let healthy = idle.as_mut().is_some_and(|db| match db {
            Db::My(c) => c.ping().is_ok(),
            Db::Pg(c, _) => !c.is_closed() && c.simple_query("SELECT 1").is_ok(),
            Db::Lite(_) => false,
        });
        let db = match idle.filter(|_| healthy) {
            Some(db) => db,
            None => {
                let config = connections::credentials(state, id, None)?;
                ensure!(config["engine"] != "SQLite", "请重新打开本地数据库");
                permit.born = Instant::now();
                engine::connect(&config, name)?
            }
        };
        ensure!(self.generation(id)? == generation, "连接已变更，请重新执行");
        Ok(Arc::new(Lease {
            db: Some(Mutex::new(db)),
            permit: Some(permit),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn limits() -> Limits {
        Limits {
            wait: Duration::from_millis(40),
            ..Limits::read(&json!({"poolMax":2,"poolGlobalMax":3}))
        }
    }

    #[test]
    fn limits_release_and_invalidation() -> Result<()> {
        let pool = Arc::new(Pool::default());
        let a = pool.reserve(1, "a", 0, limits())?;
        let b = pool.reserve(1, "b", 0, limits())?;
        assert!(pool.reserve(1, "c", 0, limits()).is_err());
        let c = pool.reserve(2, "c", 0, limits())?;
        assert!(pool.reserve(3, "d", 0, limits()).is_err());
        drop(c);
        let free = pool.reserve(3, "d", 0, limits())?;
        pool.invalidate(1)?;
        drop((a, b, free));
        assert!(pool.reserve(1, "a", 0, limits()).is_err());
        assert!(pool.reserve(1, "a", 1, limits()).is_ok());
        assert!(lock(&pool.state)?.active.is_empty());
        Ok(())
    }

    #[test]
    fn waits_for_return_and_reaps_expired_slots() -> Result<()> {
        let pool = Arc::new(Pool::default());
        let a = pool.reserve(1, "a", 0, limits())?;
        let mut b = pool.reserve(1, "b", 0, limits())?;
        let other = pool.clone();
        let waiter = std::thread::spawn(move || {
            other.reserve(1, "a", 0, Limits::read(&json!({"poolMax":2,"poolWait":1})))
        });
        std::thread::sleep(Duration::from_millis(15));
        drop(a);
        drop(waiter.join().unwrap()?);
        b.limits.idle = Duration::ZERO;
        b.ready = Some(Mutex::new(Resource::Sql(Db::Lite(
            Connection::open_in_memory()?,
        ))));
        drop(b);
        pool.reap();
        assert!(lock(&pool.state)?.idle.is_empty());
        Ok(())
    }

    #[test]
    #[ignore = "requires isolated local MySQL fixture with pool_a, pool_b and pool_test"]
    fn local_mysql_pool() -> Result<()> {
        let port = std::env::var("NEXORA_TEST_MYSQL_PORT")?.parse::<u16>()?;
        let tmp = tempfile::tempdir()?;
        let state = Backend::new(store::open(tmp.path())?);
        let cfg = json!({"engine":"MySQL","host":"127.0.0.1","username":"pool_test","port":port,
            "name":"pool-test","savePassword":false});
        let key = id(&state.dispatch("connections_create", &cfg, None)?)?;
        let input = json!({"connectionId":key});
        state.dispatch("connections_open", &input, None)?;
        let get = |name: &str| state.client(key, name, false);
        let pid = |handle: &Handle| -> Result<u32> {
            match &*lock(handle)? {
                Db::My(c) => Ok(c.connection_id()),
                _ => bail!("not MySQL"),
            }
        };
        let a = get("pool_a")?;
        let first = pid(&a)?;
        let second = get("pool_a")?;
        assert_ne!(first, pid(&second)?);
        {
            let mut db = lock(&a)?;
            db.command("CREATE TEMPORARY TABLE nx_tmp (id INT)")?;
            db.command("SET @nx_var=7")?;
            db.command("BEGIN")?;
            db.command("INSERT INTO items VALUES(77)")?;
            db.command("USE pool_b")?;
        }
        drop(a);
        let a = get("pool_a")?;
        assert_eq!(first, pid(&a)?);
        assert_eq!(
            lock(&a)?
                .exec(
                    "SELECT DATABASE(), @nx_var, COUNT(*) FROM items WHERE id=77",
                    1
                )?
                .rows[0],
            json!(["pool_a", null, "0"])
        );
        assert!(lock(&a)?.exec("SELECT * FROM nx_tmp", 1).is_err());
        drop(a);
        lock(&second)?.command(&format!("KILL CONNECTION {first}"))?;
        let revived = get("pool_a")?;
        assert_ne!(pid(&revived)?, first);
        let other = get("pool_b")?;
        assert_eq!(
            lock(&other)?.exec("SELECT DATABASE()", 1)?.rows[0][0],
            "pool_b"
        );
        let source_id = pid(&second)?;
        let target_id = pid(&other)?;
        drop((other, second));
        let prefix = format!("nx_{}", uuid::Uuid::new_v4().simple());
        let data_table = format!("{prefix}_src");
        {
            let client = get("pool_a")?;
            let mut db = lock(&client)?;
            db.command(&format!("CREATE TABLE {data_table} (id INT PRIMARY KEY)"))?;
            db.command(&format!("INSERT INTO {data_table} VALUES(1),(2),(3)"))?;
        }
        let pairs = (0..3)
            .map(|n| json!({"source":data_table,"target":format!("{prefix}_{n}")}))
            .collect::<Vec<_>>();
        let mut job = json!({"taskId":"pool-migration","mode":"transfer","strategy":"append",
            "acknowledged":true,"content":"both","onError":"stop","pairs":pairs,
            "source":{"connectionId":key,"databaseName":"pool_a"},
            "target":{"connectionId":key,"databaseName":"pool_b"}});
        let preview = state.dispatch("tools_transfer_plan", &job, None)?;
        job["planId"] = preview["planId"].clone();
        let result = state.dispatch("tools_job", &job, None)?;
        ensure!(result["success"] == true, "{result}");
        assert_eq!(array(&result, "committed").len(), 3);
        assert_eq!(pid(&get("pool_a")?)?, source_id);
        assert_eq!(pid(&get("pool_b")?)?, target_id);
        for n in 0..3 {
            let client = get("pool_b")?;
            assert_eq!(
                lock(&client)?
                    .exec(&format!("SELECT SUM(id) FROM {prefix}_{n}"), 1)?
                    .count()?,
                6
            );
        }
        job["content"] = json!("data");
        let preview = state.dispatch("tools_transfer_plan", &job, None)?;
        assert!(array(&preview, "steps").iter().all(|t| t["exists"] == true));
        let editor = state.client(key, "pool_a", true)?;
        assert_ne!(pid(&editor)?, source_id);
        drop(editor);
        state.close(key)?;
        drop(revived);
        assert!(lock(&state.pool.state)?.idle.is_empty());
        assert!(get("pool_a").is_err());
        Ok(())
    }
}
