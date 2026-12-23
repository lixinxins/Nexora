"""一个进程持有一个达梦连接。配置和命令仅通过匿名管道按行传递。"""
import json
import sys
import dmPython


def reply(payload):
    print(json.dumps(payload, default=str), flush=True)


host, port, user, password, schema = json.loads(sys.stdin.readline())
try:
    db = dmPython.connect(server=host, port=port, user=user, password=password, autoCommit=False)
    try:
        if schema:
            cur = db.cursor()
            try:
                cur.execute('SET SCHEMA "' + schema.replace('"', '""') + '"')
            finally:
                cur.close()
        reply({"success": True})
        for line in sys.stdin:
            cur = db.cursor()
            try:
                cur.execute(json.loads(line))
                columns = [c[0] for c in (cur.description or [])]
                rows = cur.fetchall() if columns else []
                payload = dict(success=True, names=columns, rows=rows, affected=max(cur.rowcount, 0))
                db.commit()
                reply(payload)
            except Exception:
                db.rollback()
                raise
            finally:
                cur.close()
    finally:
        db.close()
except Exception as error:
    message = str(error)
    reply(dict(success=False, error=message.replace(password, "***") if password else message))
