use super::*;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::time::{Duration, Instant};

// 守卫必须在释放数据库连接锁之前销毁，避免迟到的中断影响下一个任务。
pub(super) struct Watch {
    _end: mpsc::Sender<()>,
    query: Arc<queries::Job>,
}
impl Drop for Watch {
    fn drop(&mut self) {
        let _ = self.query.clear();
    }
}
impl Watch {
    fn start(
        state: &Backend,
        loc: &Value,
        db: &Db,
        stop: Arc<AtomicBool>,
        deadline: Option<Instant>,
    ) -> Result<Self> {
        let query = Arc::new(queries::Job::new());
        query.arm(state, id(loc)?, db)?;
        let (_end, rx) = mpsc::channel();
        let handle = query.clone();
        std::thread::spawn(move || {
            while let Err(RecvTimeoutError::Timeout) = rx.recv_timeout(Duration::from_millis(80)) {
                let timed = deadline.is_some_and(|d| Instant::now() >= d);
                if timed || stop.load(Ordering::Acquire) {
                    let _ = handle.stop(timed);
                    break;
                }
            }
        });
        Ok(Self { _end, query })
    }
    pub(super) fn preview(
        state: &Backend,
        input: &Value,
        loc: &Value,
        db: &Db,
    ) -> Result<Option<Self>> {
        Self::preflight(state, input, loc, db, Instant::now())
    }
    pub(super) fn preflight(
        state: &Backend,
        input: &Value,
        loc: &Value,
        db: &Db,
        started: Instant,
    ) -> Result<Option<Self>> {
        let deadline = input["timeout"]
            .as_u64()
            .filter(|n| *n > 0)
            .and_then(|n| started.checked_add(Duration::from_secs(n)));
        ensure!(deadline.is_none_or(|d| Instant::now() < d), "预检查超时");
        let token = lock(&state.transfers)?.get(text(input, "taskId")).cloned();
        token
            .map(|stop| Self::start(state, loc, db, stop, deadline))
            .transpose()
    }
}
impl Job<'_> {
    pub(super) fn watch(&self, loc: &Value, db: &Db) -> Result<Watch> {
        self.check()?;
        let deadline = if self.timeout == 0 {
            None
        } else {
            self.started.checked_add(Duration::from_secs(self.timeout))
        };
        Watch::start(self.state, loc, db, self.stop.clone(), deadline)
    }
}
