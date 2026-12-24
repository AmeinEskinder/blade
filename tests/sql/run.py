#!/usr/bin/env python3
"""Random queries on BLADE and on the SQLite of Python. Usage: tests/sql/run.py PORT FIRST_SEED SEEDS

An answer must be the same. BLADE may refuse a query, but not many. SQLite has to be 3.44 or newer."""

import json, random, re, sqlite3, subprocess, sys, tempfile, time, urllib.request

COLUMNS = {"u": ["id", "v", "k"], "p": ["id", "uid", "t", "k"], "c": ["id", "pid", "q"],
           "mix": ["i", "t", "n", "b", "r", "x"], "txt": ["name", "num"]}
NUMBERS = {"u": ["id", "k"], "p": ["id", "uid", "k"], "c": ["id", "pid"]}
LINKS = {"up": "uid = {o}.id", "pc": "pid = {o}.id", "pu": "id = {o}.uid", "cp": "id = {o}.pid", "uu": "id = {o}.id",
         "pp": "uid = {o}.uid", "cc": "pid = {o}.pid", "uc": "pid = {o}.id", "cu": "id = {o}.pid"}
TEXTS = ["'ann'", "'ANN'", "''", "'a''b'", "'x\"y'", "'café'", "'long long long long'"]
VALUES = ["1", "2", "5", "0", "'1'", "'2'", "'5'", "'0'", "1.0", "2.5", "'2.5'", "'1.0'", "x'31'", "x'35'", "NULL", "'abc'", "'ABC'",
          "'a'", "'A'", "''", "' 1'", "9007199254740993", "'9007199254740993'"]


def tables(r):
    out = ["CREATE TABLE u(id INTEGER PRIMARY KEY, k INT, v TEXT)", "CREATE TABLE p(id INTEGER PRIMARY KEY, uid INT, k INT, t TEXT)",
           "CREATE TABLE c(id INTEGER PRIMARY KEY, pid INT, q TEXT)", "CREATE TABLE mix(i INTEGER, t TEXT, n NUMERIC, b BLOB, r REAL, x TEXT COLLATE NOCASE)",
           "CREATE TABLE txt(name TEXT COLLATE NOCASE, num NUMERIC)"]
    some = lambda *of: str(r.choice(of))
    out += [f"INSERT INTO u(k, v) VALUES({some(1, 2, 3, 4, 5)}, {some(*TEXTS)})" for _ in range(r.choice([1, 3, 8]))]
    out += [f"INSERT INTO p(uid, k, t) VALUES({some(1, 2, 3, 4, 'NULL')}, {some(1, 2, 3, 4, 5)}, {some(*TEXTS)})" for _ in range(r.choice([2, 10, 30]))]
    out += [f"INSERT INTO c(pid, q) VALUES({some(1, 2, 3, 9, 'NULL')}, {some(*TEXTS)})" for _ in range(r.choice([0, 5, 30]))]
    out += [f"INSERT INTO mix VALUES({', '.join(r.choice(VALUES) for _ in range(6))})" for _ in range(25)]
    out += [f"INSERT INTO txt VALUES({some(*VALUES)}, {some(*VALUES)})" for _ in range(6)]
    for table, columns in COLUMNS.items():
        for column in columns:
            if column != "id" and r.random() < .4:
                out.append(f"CREATE INDEX {table}_{column} ON {table}({column}{r.choice(['', '', ' DESC', ' COLLATE NOCASE'])})")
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


def main():
    port, first, seeds = map(int, sys.argv[1:])
    server = subprocess.Popen(["./bin/blade", "serve", "tests/sql", "--port", str(port), "--data", tempfile.mkdtemp(), "--cells", "1"], stderr=subprocess.DEVNULL)
    same = refused = 0; wrong = []
    try:
        for seed in range(first, first + seeds):
            r = random.Random(seed); db = sqlite3.connect(":memory:")
            queries = [Nested(r).query() if r.random() < .5 else typed(r) for _ in range(200)]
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
            for at in range(0, len(queries), 20):
                for sql, got in zip(queries[at:at + 20], ask(queries[at:at + 20])):
                    want = [list(row) for row in db.execute(sql)]
                    if got == want: same += 1
                    elif isinstance(got, str) and re.search("unsupported|resource limit", got): refused += 1
                    else: wrong.append((len(sql), seed, sql, got, want))
    finally:
        server.terminate(); server.wait()
    for _, seed, sql, got, want in sorted(wrong)[:5]: print(f"FAIL  sql: seed {seed}: {sql}\n      got:  {str(got)[:400]}\n      want: {str(want)[:400]}")
    print(f"{'FAIL' if wrong or refused * 10 > same else 'ok'}    sql: {same} random queries as SQLite {sqlite3.sqlite_version}, {refused} refused, {len(wrong)} wrong")
    sys.exit(bool(wrong) or refused * 10 > same)


main()
