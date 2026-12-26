"""Open the D1 export from tests/apps/storage with the system SQLite."""
import pathlib, sqlite3, sys

path = pathlib.Path(sys.argv[1])
image = path.read_bytes()
assert image.startswith(b"SQLite format 3\0"), image[:100]
assert b"_blade_" not in image
db = sqlite3.connect(path)
assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
assert db.execute("SELECT * FROM names").fetchall() == [("Ann",), ("Ann",)]
assert db.execute("SELECT data FROM users INDEXED BY by_name WHERE name = 'Ann' ORDER BY id").fetchall() == [(b"\x01\x02",), (None,)]
assert db.execute("SELECT b FROM payload").fetchone() == (bytes(12000),)
db.execute("INSERT INTO t VALUES (1)")
assert db.execute("SELECT n FROM log").fetchall() == [("yes",), (2,), ("yes",), (2,)]
print("ok    D1 SQLite export with view, index, overflow blob and trigger")
