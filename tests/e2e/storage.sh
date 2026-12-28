echo "# R2 staging and alarm cleanup"
fresh tests/apps/storage --cells 1
check "prepare aborted, abandoned, active and completed uploads" "$(get staging)" staged
stop
python3 - "$work/data" <<'PY' || failed=1
import pathlib, sqlite3, sys
path, = pathlib.Path(sys.argv[1]).glob("part-*/$R2/*.sqlite")
with sqlite3.connect(path) as db:
    assert sorted(db.execute("SELECT key FROM uploads")) == [("abandoned",), ("active",)]
    assert db.execute("SELECT count(*) FROM parts").fetchone() == (2,)
    db.execute("UPDATE uploads SET begun = 1 WHERE key = 'abandoned'")
    db.execute("INSERT INTO blobs(unused) VALUES (1)")
    db.execute("INSERT INTO chunks VALUES (last_insert_rowid(), 0, x'ff')")
    db.execute("UPDATE _blade_meta SET alarm = 1")
with sqlite3.connect(path.parents[1] / "alarms.sqlite") as db:
    db.execute("UPDATE alarms SET due = 1")
PY
start tests/apps/storage --cells 1
check_app "after alarm" inspect
python3 - "$work/data" <<'PY' || failed=1
import pathlib, sqlite3, sys, time
path, = pathlib.Path(sys.argv[1]).glob("part-*/$R2/*.sqlite")
with sqlite3.connect(path) as db:
    for _ in range(100):
        counts = [db.execute("SELECT count(*) FROM " + table).fetchone()[0]
                  for table in ("uploads", "parts", "objects", "blobs", "chunks")]
        if counts == [1, 1, 1, 2, 2]: break
        time.sleep(0.05)
    assert counts == [1, 1, 1, 2, 2], counts
    assert db.execute("SELECT key FROM uploads").fetchone() == ("active",)
    assert db.execute("SELECT bytes FROM chunks JOIN parts USING(blob)").fetchone() == (b"active",)
    assert db.execute("SELECT alarm FROM _blade_meta").fetchone()[0] > time.time() * 1000
print("ok    expired staging and orphan chunks reclaimed, live parts and object preserved")
PY
stop
. tests/e2e/operations.inc
