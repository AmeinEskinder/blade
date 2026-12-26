// npm packages as they come, bundled by the esbuild beside them. `/` checks itself.
import { DurableObject } from "cloudflare:workers";
import { execFile } from "node:child_process";
import { generateKeyPairSync, verify } from "node:crypto";
import { Buffer } from "node:buffer";
import { and, desc, eq, gt, relations, sql } from "drizzle-orm";
import { drizzle as d1 } from "drizzle-orm/d1";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { alias, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { buildSchema, graphql } from "graphql";
import { AutoRouter, error } from "itty-router";
import jwt from "jsonwebtoken";
import { importPKCS8, importSPKI, jwtVerify, SignJWT } from "jose";
import { marked } from "marked";
import xml2js from "xml2js";
import { z } from "zod";

// Hono

const api = new Hono().basePath("/api");
api.use("*", cors({ origin: "https://example.com" }));
api.use("*", async (c, next) => { c.set("user", "ada"); await next(); c.header("x-after", "1"); });
api.get("/users/:id{[0-9]+}", (c) => c.json({ id: c.req.param("id"), q: c.req.query("q"), user: c.get("user") }));
api.post("/echo", async (c) => c.json({ got: await c.req.json() }, 201));
api.get("/refuse", () => { throw new HTTPException(418, { message: "teapot" }); });
api.get("/break", () => { throw new Error("broken"); });
api.onError((e, c) => e instanceof HTTPException ? e.getResponse() : c.text("handled " + e.message, 500));
api.notFound((c) => c.text("nothing here", 404));
const hono = async (path, init) => await api.fetch(new Request("https://x/api" + path, init));

// itty-router

const itty = AutoRouter({ base: "/i" });
itty
  .get("/hello/:name", ({ name, query }) => ({ hello: name, query }))
  .post("/sum", async (request) => (await request.json()).reduce((a, b) => a + b, 0))
  .get("/refuse", () => error(403, "no"))
  .all("*", () => error(404));
const route = async (path, init) => await itty.fetch(new Request("https://x/i" + path, init));

// Zod

const User = z.object({
  name: z.string().min(2),
  age: z.coerce.number().int().positive().optional(),
  email: z.email(),
  tags: z.array(z.string()).default([]),
  kind: z.enum(["admin", "guest"]).catch("guest"),
}).strict();
const Shape = z.discriminatedUnion("type", [
  z.object({ type: z.literal("circle"), r: z.number() }),
  z.object({ type: z.literal("box"), w: z.number(), h: z.number() }),
]);

// Drizzle

const users = sqliteTable("users", { id: integer("id").primaryKey({ autoIncrement: true }), name: text("name").notNull(), age: integer("age"), at: integer("at", { mode: "timestamp" }) });
const posts = sqliteTable("posts", { id: integer("id").primaryKey(), userId: integer("user_id").references(() => users.id), title: text("title").notNull(), meta: text("meta", { mode: "json" }) });
const usersRelations = relations(users, ({ many }) => ({ posts: many(posts) }));
const postsRelations = relations(posts, ({ one }) => ({ user: one(users, { fields: [posts.userId], references: [users.id] }) }));
const schema = { users, posts, usersRelations, postsRelations };
const TABLES = [
  "DROP TABLE IF EXISTS posts", "DROP TABLE IF EXISTS users",
  "CREATE TABLE users(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, age INTEGER, at INTEGER)",
  "CREATE TABLE posts(id INTEGER PRIMARY KEY, user_id INTEGER, title TEXT NOT NULL, meta TEXT)",
];

export class Db extends DurableObject {
  async run() {
    for (const table of TABLES) this.ctx.storage.sql.exec(table);
    const db = drizzle(this.ctx.storage, { schema });
    const made = db.insert(users).values([{ name: "ada", age: 36, at: new Date(5000) }, { name: "bob", age: 20 }]).returning().all();
    db.insert(posts).values({ id: 1, userId: 1, title: "hi", meta: { a: [1] } }).run();
    db.update(users).set({ age: sql`${users.age} + 1` }).where(eq(users.name, "bob")).run();
    const old = alias(users, "old");
    let undone = false;
    try { db.transaction((tx) => { tx.delete(users).run(); throw new Error("no"); }); } catch { undone = db.select().from(users).all().length === 2; }
    return {
      made: made.map((user) => user.id),
      date: made[0].at.getTime(),
      where: db.select({ name: users.name }).from(users).where(and(gt(users.age, 20), eq(users.name, "bob"))).orderBy(desc(users.id)).all(),
      join: db.select().from(posts).innerJoin(old, eq(old.id, posts.userId)).all().map((row) => [row.old.name, row.posts.meta]),
      query: await db.query.users.findMany({ columns: { name: true }, orderBy: (user, { desc }) => desc(user.id) }),
      withOne: await db.query.posts.findMany({ columns: { title: true }, with: { user: { columns: { name: true } } } }),
      jsonEach: [...this.ctx.storage.sql.exec("SELECT u.name, j.value FROM users u, posts p, json_each(p.meta, '$.a') j WHERE p.user_id = u.id AND u.name GLOB 'a*'")].map((r) => [r.name, r.value]),
      undone,
      withMany: await this.nested(db),
    };
  }
  // Three relations deep, with everything `with:` takes.
  nested(db) {
    db.insert(posts).values([{ id: 2, userId: 1, title: "b" }, { id: 3, userId: 1, title: "c" }, { id: 4, userId: 2, title: "d", meta: [1] }]).run();
    return db.query.users.findMany({
      columns: { name: true },
      orderBy: (user, { asc }) => asc(user.id),
      with: {
        posts: {
          columns: { title: true }, orderBy: desc(posts.id), limit: 2, extras: { loud: sql`upper(${posts.title})`.as("loud") },
          with: { user: { columns: { name: true }, with: { posts: { columns: { id: true, meta: true }, where: gt(posts.id, 1) } } } },
        },
      },
    });
  }
}

const CHECKS = {
  "hono: route, query, middleware": async () => {
    const answer = await hono("/users/7?q=x", { headers: { origin: "https://example.com" } });
    return [await answer.json(), answer.headers.get("x-after"), answer.headers.get("access-control-allow-origin")];
  },
  "hono: body and status": async () => {
    const answer = await hono("/echo", { method: "POST", body: "[1]", headers: { "content-type": "application/json" } });
    return [answer.status, await answer.json()];
  },
  "hono: errors": async () => await Promise.all(["/refuse", "/break", "/users/x"].map(async (path) => { const answer = await hono(path); return [answer.status, await answer.text()]; })),
  "hono: preflight": async () => (await hono("/echo", { method: "OPTIONS", headers: { origin: "https://example.com" } })).status,
  "itty: routes": async () => [await (await route("/hello/bob?a=1")).json(), await (await route("/sum", { method: "POST", body: "[1,2]" })).json()],
  "itty: errors": async () => [(await route("/refuse")).status, await (await route("/other")).json()],
  "zod: parse": () => User.parse({ name: "ada", age: "36", email: "a@b.co", kind: "other" }),
  "zod: issues": () => User.safeParse({ name: "a", age: 1.5, email: "x", more: 1 }).error.issues.map((issue) => [issue.code, issue.path.join("."), issue.message]),
  "zod: union, transform, JSON schema": () => [Shape.parse({ type: "box", w: 1, h: 2 }), z.string().transform((s) => s.length).parse("four"), z.toJSONSchema(Shape).oneOf.length],
  "drizzle: Durable Object": async (env) => await env.DB.getByName("db").run(),
  "drizzle: D1": async (env) => {
    for (const table of TABLES) await env.D1.prepare(table).run();
    const db = d1(env.D1, { schema });
    const other = alias(users, "other");
    await db.batch([
      db.insert(users).values({ name: "eve" }),
      db.insert(users).values({ name: "bob", age: 3 }),
      db.insert(posts).values({ id: 1, userId: 1, title: "note", meta: { a: [7] } }),
    ]);
    return [
      await db.select({ name: users.name, title: posts.title, author: other.name }).from(posts)
        .rightJoin(users, eq(posts.userId, users.id)).fullJoin(other, eq(users.id, other.id)).orderBy(users.id, posts.id),
      await db.select().from(users).where(eq(users.name, "eve")),
      await db.query.users.findFirst({ where: gt(users.age, 1), columns: { name: true } }),
      await db.query.posts.findFirst({ columns: { title: true }, with: { user: { columns: { name: true } } } }),
    ];
  },
};

// Packages in the old style: `require`, `EventEmitter` without `new`, `util.inherits`, names on the global object.
Object.assign(CHECKS, {
  "asymmetric JWTs": async () => {
    const subjects = [];
    for (const [alg, type, options] of [
      ["RS256", "rsa", { modulusLength: 2048 }], ["ES256", "ec", { namedCurve: "prime256v1" }], ["EdDSA", "ed25519", {}],
    ]) {
      const { publicKey, privateKey } = generateKeyPairSync(type, options);
      const pub = await importSPKI(publicKey.export({ type: "spki", format: "pem" }), alg);
      const priv = await importPKCS8(privateKey.export({ type: "pkcs8", format: "pem" }), alg);
      const token = await new SignJWT({ sub: alg }).setProtectedHeader({ alg }).sign(priv);
      if (alg === "EdDSA") {
        const [header, payload, signature] = token.split(".");
        if (!verify(null, Buffer.from(header + "." + payload), publicKey, Buffer.from(signature, "base64url"))) throw new Error(alg);
        subjects.push((await jwtVerify(token, pub)).payload.sub);
      } else {
        subjects.push(jwt.verify(token, publicKey, { algorithms: [alg] }).sub);
        const signed = jwt.sign({ sub: alg }, privateKey, { algorithm: alg, noTimestamp: true });
        subjects.push((await jwtVerify(signed, pub)).payload.sub);
      }
    }
    return subjects;
  },
  "jsonwebtoken": () => {
    const token = jwt.sign({ sub: "123" }, "secret", { algorithm: "HS256", noTimestamp: true });
    let wrong;
    try { jwt.verify(token, "other"); } catch (e) { wrong = e.message; }
    return [token, jwt.verify(token, "secret").sub, wrong];
  },
  "xml2js": async () => [(await xml2js.parseStringPromise("<a><b x='1'>t</b></a>")).a.b[0], new xml2js.Builder({ headless: true }).buildObject({ a: "1" })],
  "marked": () => marked.parse("# hi &copy;\n\n- a\n- **b**\n"),
  "graphql": async () => {
    const schema = buildSchema("type Query { hello(name: String!): String, list: [Int] }");
    return await graphql({ schema, source: '{ hello(name: "ada") list }', rootValue: { hello: async ({ name }) => "hi " + name, list: [1, 2] } });
  },
  "a node: module that is missing": () => { try { execFile(); } catch (e) { return e.message; } },
});

const WANT = {
  "asymmetric JWTs": ["RS256", "RS256", "ES256", "ES256", "EdDSA"],
  "jsonwebtoken": ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.jROrizwXV3Yj14Ofaz1zAq07YgNrxjQNyL-0slLq5Tw", "123", "invalid signature"],
  "xml2js": [{ _: "t", $: { x: "1" } }, "<a>1</a>"],
  "marked": "<h1>hi &copy;</h1>\n<ul>\n<li>a</li>\n<li><strong>b</strong></li>\n</ul>\n",
  "graphql": { data: { hello: "hi ada", list: [1, 2] } },
  "a node: module that is missing": "node:child_process.execFile is not supported by BLADE",
  "hono: route, query, middleware": [{ id: "7", q: "x", user: "ada" }, "1", "https://example.com"],
  "hono: body and status": [201, { got: [1] }],
  "hono: errors": [[418, "teapot"], [500, "handled broken"], [404, "nothing here"]],
  "hono: preflight": 204,
  "itty: routes": [{ hello: "bob", query: { a: "1" } }, 3],
  "itty: errors": [403, { status: 404, error: "Not Found" }],
  "zod: parse": { name: "ada", age: 36, email: "a@b.co", tags: [], kind: "guest" },
  "zod: issues": [
    ["too_small", "name", "Too small: expected string to have >=2 characters"],
    ["invalid_type", "age", "Invalid input: expected int, received number"],
    ["invalid_format", "email", "Invalid email address"],
    ["unrecognized_keys", "", "Unrecognized key: \"more\""],
  ],
  "zod: union, transform, JSON schema": [{ type: "box", w: 1, h: 2 }, 4, 2],
  "drizzle: Durable Object": {
    made: [1, 2], date: 5000, where: [{ name: "bob" }], join: [["ada", { a: [1] }]],
    query: [{ name: "bob" }, { name: "ada" }],
    withOne: [{ title: "hi", user: { name: "ada" } }],
    jsonEach: [["ada", 1]],
    undone: true,
    withMany: [
      { name: "ada", posts: [
        { title: "c", loud: "C", user: { name: "ada", posts: [{ id: 2, meta: null }, { id: 3, meta: null }] } },
        { title: "b", loud: "B", user: { name: "ada", posts: [{ id: 2, meta: null }, { id: 3, meta: null }] } },
      ] },
      { name: "bob", posts: [{ title: "d", loud: "D", user: { name: "bob", posts: [{ id: 4, meta: [1] }] } }] },
    ],
  },
  "drizzle: D1": [
    [{ name: "eve", title: "note", author: "eve" }, { name: "bob", title: null, author: "bob" }],
    [{ id: 1, name: "eve", age: null, at: null }], { name: "bob" }, { title: "note", user: { name: "eve" } }],
};

export default {
  async fetch(_, env) {
    const results = {};
    for (const [name, check] of Object.entries(CHECKS)) {
      let got;
      try { got = JSON.stringify(await check(env)); } catch (e) { got = String(e?.stack ?? e); }
      results[name] = got === JSON.stringify(WANT[name]) ? "ok" : got;
    }
    return Response.json(results);
  },
};
