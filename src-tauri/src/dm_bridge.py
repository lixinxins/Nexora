"""达梦官方驱动适配。连接信息只通过匿名管道传递。"""
import json
import sys
import dmPython

host, port, user, password, schema, sql = json.load(sys.stdin)
try:
    db = dmPython.connect(server=host, port=port, user=user, password=password, autoCommit=False)
    try:
        cur = db.cursor()
        if schema:
            cur.execute('SET SCHEMA "' + schema.replace('"', '""') + '"')
        cur.execute(sql)
        columns = [c[0] for c in (cur.description or [])]
        rows = cur.fetchall() if columns else []
        payload = json.dumps(dict(success=True, names=columns, rows=rows, affected=max(cur.rowcount, 0)), default=str)
        db.commit()
        print(payload)
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
except dmPython.Error as error:
    print(json.dumps(dict(success=False, error=str(error).replace(password, "***") if password else str(error))))
