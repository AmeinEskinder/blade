#!/usr/bin/env python3
"""Random queries on BLADE and on the SQLite of Python. Usage: tests/sql/run.py PORT FIRST_SEED SEEDS

An answer must be the same. BLADE may refuse a query, but not many, and must refuse one that never ends. What a
subquery hands on as JSON differs between versions of SQLite: an older one than 3.54 is replaced by that, built here."""

import hashlib, io, json, os, pathlib, random, re, sqlite3, subprocess, sys, tempfile, time, urllib.request, zipfile

SQLITE = "https://sqlite.org/2026/sqlite-amalgamation-3540100.zip", "0a9c8e34352dad46006aa82836d5383bff9dc6bc9ce5a60553c05aa30e6ad1f9"

COLUMNS = {"u": ["id", "v", "k"], "p": ["id", "uid", "t", "k"], "c": ["id", "pid", "q"],
           "mix": ["i", "t", "n", "b", "r", "x"], "txt": ["name", "num"]}
NUMBERS = {"u": ["id", "k"], "p": ["id", "uid", "k"], "c": ["id", "pid"]}
LINKS = {"up": "uid = {o}.id", "pc": "pid = {o}.id", "pu": "id = {o}.uid", "cp": "id = {o}.pid", "uu": "id = {o}.id",
         "pp": "uid = {o}.uid", "cc": "pid = {o}.pid", "uc": "pid = {o}.id", "cu": "id = {o}.pid"}
TEXTS = ["'ann'", "'ANN'", "''", "'a''b'", "'x\"y'", "'café'", "'long long long long'"]
VALUES = ["1", "2", "5", "0", "'1'", "'2'", "'5'", "'0'", "1.0", "2.5", "'2.5'", "'1.0'", "x'31'", "x'35'", "NULL", "'abc'", "'ABC'",
          "'a'", "'A'", "''", "' 1'", "9007199254740993", "'9007199254740993'"]

ENDLESS = ["SELECT 1 UNION ALL SELECT n + 1 FROM w", "SELECT 1 UNION ALL SELECT w.n FROM w, mix", "SELECT 'ab' UNION ALL SELECT n || n FROM w"]


def right_sqlite():
    """Starts this program again with the SQLite of workerd if Python has another one: a newer one corrects some answers."""
    if sqlite3.sqlite_version == "3.54.1": return
    built = pathlib.Path(__file__).parent / ".sqlite"
    if str(built) in os.environ.get("LD_LIBRARY_PATH", ""): sys.exit(f"FAIL  sql: Python keeps to its own SQLite {sqlite3.sqlite_version}")
    if not (built / "libsqlite3.so.0").exists():
        url, digest = SQLITE
        archive = urllib.request.urlopen(url, timeout=60).read()
        if hashlib.sha256(archive).hexdigest() != digest: sys.exit(f"FAIL  sql: {url} is not what it was")
        with tempfile.TemporaryDirectory() as work:
            source = zipfile.ZipFile(io.BytesIO(archive)).extract("sqlite-amalgamation-3540100/sqlite3.c", work)
            subprocess.run(["cc", "-O1", "-shared", "-fPIC", "-o", f"{work}/lib", source], check=True)
            built.mkdir(exist_ok=True); (built / "libsqlite3.so.0").write_bytes(pathlib.Path(work, "lib").read_bytes())
    os.execve(sys.executable, [sys.executable, *sys.argv], os.environ | {"LD_LIBRARY_PATH": str(built)})


def tables(r):
    out = ["CREATE TABLE u(id INTEGER PRIMARY KEY, k INT, v TEXT)", "CREATE TABLE p(id INTEGER PRIMARY KEY, uid INT, k INT, t TEXT)",
           "CREATE TABLE c(id INTEGER PRIMARY KEY, pid INT, q TEXT)", "CREATE TABLE mix(i INTEGER, t TEXT, n NUMERIC, b BLOB, r REAL, x TEXT COLLATE NOCASE)",
           "CREATE TABLE edge(a INT, b INT)", "CREATE TABLE txt(name TEXT COLLATE NOCASE, num NUMERIC)"]
    some = lambda *of: str(r.choice(of))
    out += [f"INSERT INTO u(k, v) VALUES({some(1, 2, 3, 4, 5)}, {some(*TEXTS)})" for _ in range(r.choice([1, 3, 8]))]
    out += [f"INSERT INTO p(uid, k, t) VALUES({some(1, 2, 3, 4, 'NULL')}, {some(1, 2, 3, 4, 5)}, {some(*TEXTS)})" for _ in range(r.choice([2, 10, 30]))]
    out += [f"INSERT INTO c(pid, q) VALUES({some(1, 2, 3, 9, 'NULL')}, {some(*TEXTS)})" for _ in range(r.choice([0, 5, 30]))]
    out += [f"INSERT INTO mix VALUES({', '.join(r.choice(VALUES) for _ in range(6))})" for _ in range(25)]
    out += [f"INSERT INTO txt VALUES({some(*VALUES)}, {some(*VALUES)})" for _ in range(6)]
    out += [f"INSERT INTO edge VALUES({some(1, 2, 3, 4, 5)}, {some(1, 2, 3, 4, 5, 6, 'NULL')})" for _ in range(r.choice([3, 8, 12]))]
    if r.random() < .5: out.append("CREATE INDEX edge_a ON edge(a)")
    for table, columns in COLUMNS.items():
        for column in columns:
            if column != "id" and r.random() < .4:
                out.append(f"CREATE INDEX {table}_{column} ON {table}({column}{r.choice(['', '', ' DESC', ' COLLATE NOCASE'])})")
    out += ["CREATE TABLE letters(k TEXT COLLATE NOCASE, n INT)", "INSERT INTO letters VALUES('A',1),('B',2)",
            "CREATE TABLE digits(k INT, d)", "INSERT INTO digits VALUES(1,'d')", "CREATE TABLE words(k TEXT, w)", "INSERT INTO words VALUES('1','one'),('1.0','two')"]
    return out


class Nested:
    """Rows with what belongs to them, at any depth. An aggregate that keeps an order says which."""

    def __init__(self, r):
        self.r, self.names = r, 0

    def name(self):
        self.names += 1
        return f"a{self.names}"

    def number(self, scope):
        table, name = self.r.choice(scope)
        return f"{name}.{self.r.choice(NUMBERS[table])}"

    def test(self, scope, me, depth):
        r = self.r; kind = r.random(); op = r.choice(["<", ">=", "<>", "=", "<="])
        if kind < .5: return f"{self.number([me])} {op} {r.randint(0, 5)}"
        if kind < .8 or depth == 0: return f"{self.number([me])} {op} {self.number(scope)}"
        table, name = r.choice("upc"), self.name()
        return (f"{r.choice(['', 'NOT '])}EXISTS (SELECT 1 FROM {table} {name} WHERE {name}.{LINKS[me[0] + table].format(o=me[1])}"
                f"{self.tests(scope + [me], (table, name), 0)})")

    def tests(self, scope, me, depth):
        return "".join(f" AND {self.test(scope, me, depth)}" for _ in range(self.r.choice([0, 0, 1, 2])))

    def source(self, scope, depth):
        r = self.r; outer = r.choice(scope[-2:]); table, name = r.choice("upc"), self.name()
        where = f"{name}.{LINKS[outer[0] + table].format(o=outer[1])}{self.tests(scope, (table, name), depth)}"
        if r.random() < .55: return table, name, f"{table} {name} WHERE {where}"
        tail = r.choice(["", f"ORDER BY {name}.id DESC", f"ORDER BY {name}.id DESC LIMIT {r.randint(1, 3)}", f"ORDER BY {name}.id LIMIT 2 OFFSET 1"])
        return table, name, f"(SELECT * FROM {table} {name} WHERE {where} {tail}) {name}"

    def value(self, scope, depth):
        r = self.r; table, name = scope[-1]
        if depth == 0 or r.random() < .35: return r.choice([f"{name}.{r.choice(COLUMNS[table])}", self.number([scope[-1]]) + " + 1", self.number(scope)])
        table, name, rows = self.source(scope, depth - 1); inner = scope + [(table, name)]
        value = self.value(inner, depth - 1)
        if r.random() < .35:
            return f"(SELECT json_array({value}, {self.value(inner, depth - 1)}) FROM {rows} ORDER BY {name}.id{r.choice(['', ' DESC'])} LIMIT 1{r.choice(['', ' OFFSET 1'])})"
        # One that names outer columns alone would be an aggregate of the outer query.
        value = f"json_array({name}.id, {value})"
        out = r.choice([f"json_group_array({value} ORDER BY {name}.id{r.choice(['', ' DESC'])})", f"group_concat({value}, '|' ORDER BY {name}.id)",
                        f"count({value})", f"max({value})", f"total({name}.id)"])
        if r.random() < .2: out += f" FILTER (WHERE {self.test(scope, (table, name), 0)})"
        if r.random() < .3: out = f"coalesce({out}, json_array())"
        tail = r.choice(["", "", "", " LIMIT 1", " LIMIT 1 OFFSET 1", f" GROUP BY {name}.{r.choice(NUMBERS[table])} ORDER BY min({name}.id) LIMIT 1",
                         f" GROUP BY {name}.{r.choice(NUMBERS[table])} HAVING count(*) > 1 ORDER BY min({name}.id) DESC LIMIT 1"])
        return f"(SELECT {out} FROM {rows}{tail})"

    def query(self):
        r = self.r; me = (r.choice("upc"), self.name())
        where = f" WHERE {self.test([me], me, 1)}" if r.random() < .4 else ""
        return f"SELECT {me[1]}.id, {self.value([me], r.choice([1, 2, 3, 3, 4]))} FROM {me[0]} {me[1]}{where} ORDER BY {me[1]}.id{r.choice(['', ' DESC', ' LIMIT 3 OFFSET 1'])}"


def typed(r):
    """Comparisons with an outer column of any type and collation."""
    outer, inner, deep = r.choice(["mix", "mix", "u", "p", "txt"]), r.choice(["mix", "mix", "u", "p", "c", "txt"]), r.choice(["mix", "u", "p", "txt"])

    def test(a, table_a, b, table_b):
        left, right = f"{a}.{r.choice(COLUMNS[table_a])}", f"{b}.{r.choice(COLUMNS[table_b])}"
        op = r.choice(["=", "=", "=", "=", "<", "<=", ">", ">=", "<>", "IS"])
        return r.choice([f"{left} {op} {right}"] * 4 + [f"{right} {op} {left}"] * 3 + [f"{left} BETWEEN {right} AND {b}.{r.choice(COLUMNS[table_b])}",
                        f"{left} {op} {right} COLLATE NOCASE", f"{left} {op} +{right}", f"{left} {op} CAST({right} AS TEXT)"])
    where = test("i", inner, "o", outer) + (f" AND {test('i', inner, 'o', outer)}" if r.random() < .3 else "")
    count = f"(SELECT count(*) FROM {deep} z WHERE {test('z', deep, 'i', inner)}{' AND ' + test('z', deep, 'o', outer) if r.random() < .3 else ''})"
    if r.random() < .3: where = r.choice([f"{where} AND {count} > 1", f"{count} > 0 AND {where}", f"({where} OR {count} > 1)"])
    value = r.choice(["count(*)", "group_concat(i.rowid ORDER BY i.rowid)", f"sum({count})", f"json_group_array({count} ORDER BY i.rowid)", f"max({count})"])
    return f"SELECT o.rowid, (SELECT {value} FROM {inner} i WHERE {where}) FROM {outer} o ORDER BY o.rowid"


def recursive(r):
    """Tables defined by themselves: counters, trees, graphs, and values of any type and collation."""
    union, end = r.choice(["UNION", "UNION ALL"]), r.randint(1, 5)
    if r.random() < .35:
        table = r.choice(["mix", "txt"]); column = r.choice(COLUMNS[table])
        step = r.choice(["v", "v || ''", "v || 'a'", "v + 1", "upper(v)", "lower(v)", "CAST(v AS TEXT)", "coalesce(v, 1)", "x.i", "x.x", "x.b", "x.n"])
        rows = f"w JOIN mix x ON x.{r.choice('itnbrx')} = v" if "x." in step else r.choice(["w", "w JOIN edge ON a = d + 1"])
        where = r.choice(["", "", " AND v > 1", " AND v = '1'", " AND v <> 'a'", " AND v IN (1, '2', 'abc')", " AND v IN (SELECT name FROM txt)"])
        if re.search(r"x\.|\+|coal", step): union = "UNION ALL"  # which of two equal values stays, 'a' or 'A', 1 or 1.0, is up to the order
        body = f"SELECT {column}, 0 FROM {table} {union} SELECT {step}, d + 1 FROM {rows} WHERE d < {min(end, 2)}{where}"
        use = r.choice(["quote(v), typeof(v), d FROM w ORDER BY 1, 2, 3", "count(DISTINCT v), count(*) FROM w", "count(*) FROM w GROUP BY v ORDER BY 1",
                        "count(*) FROM w WHERE v = '1'", "count(*) FROM w WHERE v = 1", "count(*) FROM w WHERE v < 'B'", "count(*) FROM w" if column == "r" else "count(*) FROM w JOIN txt ON txt.name = v",
                        "count(*) FROM mix WHERE t IN (SELECT v FROM w)", "u.id, (SELECT count(*) FROM w WHERE v = u.id) FROM u ORDER BY 1"])
        return f"WITH RECURSIVE w(v, d) AS ({body}) SELECT {use}"
    if r.random() < .2:
        body = f"SELECT {r.choice(['1', 'NULL', '5'])}, 0 {union} SELECT n + {r.choice([0, 1, 3])}, d + 1 FROM w{r.choice(['', ' WHERE n < 20'])} LIMIT {r.randint(0, 40)}"
        if " + 0" in body: body = body.replace("d + 1", "d + 1 - (d = 3)")
        return f"WITH w(n, d) AS ({body}) SELECT {r.choice(['n, d', 'count(*), sum(n)', 'group_concat(n)'])} FROM w"
    near, far = r.choice([("a", "b"), ("b", "a")])
    arm = r.choice([f"SELECT {far}, d + 1 FROM w, edge WHERE {near} = n AND d < {end}", f"SELECT edge.{far}, w.d + 1 FROM edge JOIN w ON edge.{near} = w.n WHERE w.d < {end}",
                    f"SELECT {far}, d + 1 FROM w LEFT JOIN edge ON {near} = n AND {far} > d WHERE d < 3 AND n IS NOT NULL", f"SELECT n + 1, d + 1 FROM w WHERE n < {end * 6}",
                    f"SELECT n + 1, d + (SELECT count(*) FROM edge WHERE {near} = w.n) FROM w WHERE n < {end * 4}", f"SELECT u.k, d + 1 FROM w JOIN edge ON {near} = n JOIN u ON u.id = {far} WHERE d < {min(end, 3)}",
                    f"SELECT n + 2, d + 1 FROM w WHERE d < {end} AND EXISTS (SELECT 1 FROM edge WHERE {near} = w.n)", f"SELECT x.{far}, d + 1 FROM (SELECT * FROM edge WHERE a > 1) x JOIN w ON x.{near} = n WHERE d < {end}"])
    if union == "UNION" and r.random() < .3: arm = f"SELECT {far}, 0 FROM w, edge WHERE {near} = n"
    if r.random() < .2: arm += f" {union} SELECT n + 7, d + 1 FROM w WHERE n < {end * 5} AND d < 4"
    start = r.choice(["VALUES(1, 0)", "SELECT 1, 0", "SELECT id, 0 FROM u", "SELECT a, 0 FROM edge WHERE b = 2", "SELECT 1, 0 UNION SELECT 2, 0", "SELECT NULL, 0", "SELECT 1, 0 UNION ALL SELECT id, 1 FROM p"])
    name = "WITH RECURSIVE " + ("w(n, d) AS " if r.random() < .9 else f"e2 AS (SELECT * FROM edge), other(z) AS (SELECT 1 UNION ALL SELECT z + 1 FROM other WHERE z < 3), w(n, d) AS ")
    if r.random() < .2:
        start = start.replace("SELECT id, 0 FROM u", "SELECT o.id, 0"); start = start if "o.id" in start else "SELECT o.k, 0"
        return f"SELECT o.id, ({name}({start} {union} {arm}) SELECT {r.choice(['count(*)', 'sum(n)', 'max(d)', 'group_concat(n ORDER BY n)'])} FROM w) FROM u o ORDER BY o.id"
    use = r.choice(["count(*), sum(n), max(d) FROM w", "n, count(*) FROM w GROUP BY n ORDER BY n", "u.id, (SELECT count(*) FROM w WHERE w.n = u.id) FROM u ORDER BY u.id", "n, d FROM w ORDER BY n, d",
                    "a.n, count(*), max(b.d) FROM w a JOIN w b ON a.n = b.n + 1 GROUP BY a.n ORDER BY 1", "u.id, w.d FROM u LEFT JOIN w ON w.n = u.id ORDER BY 1, 2", "DISTINCT n FROM w ORDER BY n DESC LIMIT 4", "id FROM u WHERE id IN (SELECT n FROM w) ORDER BY id"])
    return f"{name}({start} {union} {arm}) SELECT {use}"


def outer_joins(r):
    """Compare names as well as values. Tie-break by the original rows, including NULL extensions."""
    for join in ["NATURAL", "NATURAL INNER", "NATURAL LEFT", "NATURAL RIGHT", "NATURAL FULL OUTER"]:
        yield f"SELECT * FROM u {join} JOIN p ORDER BY u.id, p.id"
        yield f"SELECT id, k, u.*, p.* FROM u {join} JOIN p ORDER BY u.id, p.id"
    for side in ["RIGHT", "FULL OUTER"]:
        for condition in ["ON p.uid = u.id", "USING(k)", "ON p.uid = u.id AND p.k < 3", "ON 0"]:
            yield f"SELECT * FROM u {side} JOIN p {condition} ORDER BY u.id, p.id"
        yield f"SELECT u.id, p.id FROM u {side} JOIN p ON p.uid = u.id WHERE u.id IS NULL ORDER BY p.id"
        yield f"SELECT * FROM (SELECT * FROM u WHERE 0) a {side} JOIN p USING(id) ORDER BY id"
        yield f"SELECT * FROM c {side} JOIN p ON c.pid = p.id LEFT JOIN u ON u.id = p.uid ORDER BY p.id, c.id"
        yield f"SELECT * FROM u {side} JOIN p USING(id) NATURAL FULL JOIN c ORDER BY id"
        yield f"SELECT k, count(*) FROM u {side} JOIN p USING(k) GROUP BY k ORDER BY k"
        yield f"SELECT u.id, value FROM u {side} JOIN json_each('[1,5,20]') ON u.id = value ORDER BY 1, 2"
    for _ in range(5):
        a, b = [r.choice(["RIGHT OUTER", "FULL", "LEFT", "INNER"]) for _ in range(2)]
        where = r.choice(["", " WHERE p.k < 4 OR p.id IS NULL", " WHERE u.id IS NULL", " WHERE c.id IS NULL"])
        yield (f"SELECT u.id, p.id, c.id FROM u {a} JOIN p ON u.id = p.uid AND p.k > {r.randint(1, 4)} "
               f"{b} JOIN c ON p.id = c.pid AND u.id IS NOT NULL{where} ORDER BY 1, 2, 3")
    yield ("WITH b(k,y) AS (VALUES('a',1),('c',2)), c(k,z) AS (VALUES('a',3),('c',4)) "
           "SELECT * FROM letters NATURAL FULL JOIN b NATURAL FULL JOIN c ORDER BY n, y, z")
    # The third table is compared with the first of the two before it, as text.
    for side in ["RIGHT", "FULL"]: yield f"SELECT * FROM words a {side} JOIN digits USING(k) JOIN words b USING(k) ORDER BY a.w, b.w"
    yield "SELECT * FROM u NATURAL FULL JOIN edge ORDER BY u.id, edge.rowid"
    yield ("WITH a(KeyA, x) AS (VALUES(1, 'a'),(NULL, 'b')), b(y, keyA) AS (VALUES('c', 2),('d', NULL)) "
           "SELECT *, keya, a.KeyA, b.keyA FROM a NATURAL FULL JOIN b ORDER BY x, y")


def priorities(r):
    """Observe extraction order directly. Skipped parents must still generate children."""
    for order in ["2 DESC, 1", "depth, child DESC", "d + 1 DESC, 1", "1 DESC NULLS LAST, 2", "2, 1"]:
        union = r.choice(["UNION", "UNION ALL"])
        limit = r.choice(["", f" LIMIT {r.randrange(15)} OFFSET {r.randrange(5)}"])
        yield (f"WITH RECURSIVE w(n, d) AS (SELECT 1, 0 {union} SELECT b AS child, d + 1 AS depth FROM w "
               f"JOIN edge ON a = n WHERE d < 3 ORDER BY {order}{limit}) SELECT n, d FROM w")
    for order in ["ORDER BY 2 DESC", "ORDER BY 2, 1 DESC", ""]:
        yield (f"WITH RECURSIVE w(n, d) AS (VALUES(1, 0) UNION ALL SELECT n*2, d+1 FROM w WHERE d<4 "
               f"UNION ALL SELECT n*2+1, d+1 FROM w WHERE d<4 {order} LIMIT 12 OFFSET 2) SELECT * FROM w")
    yield ("WITH RECURSIVE w(n,d) AS (VALUES(0,0),(1,0) UNION ALL SELECT letters.n, d+1 FROM w RIGHT JOIN letters "
           "ON letters.n = w.n+1 ORDER BY 2 DESC LIMIT 8) SELECT * FROM w")
    yield ("WITH RECURSIVE w(n,d) AS (VALUES(1,0),(2,0) UNION ALL SELECT letters.n, d+1 FROM letters LEFT JOIN w "
           "ON letters.n = w.n WHERE d=0 ORDER BY 1 LIMIT 8) SELECT * FROM w")
    yield ("WITH RECURSIVE w(n) AS (SELECT 'b' n UNION ALL SELECT 'C' UNION ALL SELECT NULL UNION ALL SELECT 'a' "
           "UNION ALL SELECT n||'y' FROM w WHERE length(n)<2 ORDER BY 1 COLLATE NOCASE DESC LIMIT 8 OFFSET 1) SELECT * FROM w")
    yield "WITH RECURSIVE w(n) AS (VALUES(3),(1),(2) UNION ALL SELECT n+4 FROM w ORDER BY (n+4) LIMIT 8) SELECT * FROM w"
    yield "WITH RECURSIVE w(n) AS (VALUES(1) UNION SELECT n FROM w ORDER BY 1 LIMIT -1 OFFSET 1) SELECT * FROM w"


def main():
    port, first, seeds = map(int, sys.argv[1:])
    server = subprocess.Popen(["./bin/blade", "serve", "tests/sql", "--port", str(port), "--data", tempfile.mkdtemp(), "--cells", "1"], stderr=subprocess.DEVNULL)
    same = strict = refused = 0; wrong = []
    try:
        for seed in range(first, first + seeds):
            r = random.Random(seed); db = sqlite3.connect(":memory:")
            queries = [r.choice([lambda r: Nested(r).query(), typed, recursive])(r) for _ in range(200)]
            setup = tables(r)
            for sql in setup: db.execute(sql)

            def ask(statements):
                request = urllib.request.Request(f"http://127.0.0.1:{port}/{seed}", json.dumps(statements).encode())
                for _ in range(100):
                    try: return json.loads(urllib.request.urlopen(request, timeout=30).read())
                    except ConnectionError: pass
                    except urllib.error.HTTPError as e: return [f"HTTP {e.code}"] * len(statements)
                    except urllib.error.URLError: pass
                    time.sleep(.05)
                sys.exit("FAIL  sql: blade does not answer")
            failed = [answer for answer in ask(setup) if isinstance(answer, str)]
            if failed: sys.exit(f"FAIL  sql: seed {seed}: {failed[0]}")
            # These features must agree on every query. A refusal here fails the test.
            named = [*outer_joins(r), *priorities(r)]
            for at in range(0, len(named), 10):
                batch = named[at:at + 10]
                for sql, got in zip(batch, ask([{"sql": sql} for sql in batch]), strict=True):
                    cursor = db.execute(sql)
                    want = [[col[0] for col in cursor.description], *map(list, cursor)]
                    if got == want: strict += 1
                    else: wrong.append((len(sql), seed, sql, got, want))
            limits = [f"WITH RECURSIVE w(n) AS ({body}) SELECT count(*) FROM w" for body in ENDLESS]
            if seed == first:
                limits += ["WITH RECURSIVE w(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM w ORDER BY 1 DESC) SELECT count(*) FROM w",
                           "WITH RECURSIVE w(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM w WHERE n<20000) "
                           "SELECT count(*) FROM w a FULL JOIN w b ON a.n<b.n"]
            for sql in limits:
                got = ask([sql])[0]
                if "resource limit" not in str(got): wrong.append((len(sql), seed, sql, got, "a refusal"))
            for at in range(0, len(queries), 20):
                for sql, got in zip(queries[at:at + 20], ask(queries[at:at + 20])):
                    want = [list(row) for row in db.execute(sql)]
                    if got == want: same += 1
                    elif isinstance(got, str) and re.search("unsupported|resource limit", got): refused += 1
                    else: wrong.append((len(sql), seed, sql, got, want))
    finally:
        server.terminate(); server.wait()
    print(f"      sql: {strict} join and priority queries matched rows and column names across {seeds} seeds")
    for _, seed, sql, got, want in sorted(wrong)[:5]: print(f"FAIL  sql: seed {seed}: {sql}\n      got:  {str(got)[:400]}\n      want: {str(want)[:400]}")
    print(f"{'FAIL' if wrong or refused * 10 > same else 'ok'}    sql: {same} random queries as SQLite {sqlite3.sqlite_version}, {refused} refused, {len(wrong)} wrong")
    sys.exit(bool(wrong) or refused * 10 > same)


right_sqlite()
main()
