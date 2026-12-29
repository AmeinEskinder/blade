// The Artifacts git smart-HTTP and host control API, served by the `$D1` object that
// keeps one namespace (`artifacts/<ns>`). Front routes without reading bodies and strips
// the operator token to a marker; this module owns auth against its hashes, the push
// policy, caps, bundles, content reads, tokens, webhooks and the alarm sweep.
//
// Git and host share the file because they share the store and the auth: one schema,
// one token table, one event log. `js/system/gitproto.ts` (listed before this file in
// scripts/js.sh, same scope) supplies the protocol engine; `crypto.subtle` supplies
// SHA-256 and HMAC, which stay async at the edges while every store touch runs inside
// one synchronous transaction.
//
// Error shapes mirror Cello: git answers a uniform 401 with the `Basic realm="git"`
// challenge pre-metadata, host answers `{code,message,numericCode}` with Cello's status
// map, and pushes answer per-ref `ok`/`ng` lines under report-status.

const _ART_GIT_REALM = 'Basic realm="git"';
const _ART_ZERO = "0000000000000000000000000000000000000000";
const _ART_OPERATOR = "x-blade-artifacts-operator";
const _ART_POLICY = "x-artifacts-push-policy";
const _ART_HOOK_URL = "x-blade-webhook-url";
const _ART_HOOK_SECRET = "x-blade-webhook-secret";

// Cello's numbers, as in pkg/artifact plus the two host-slice codes the handoff names.
const _ART_CODES: Record<string, { code: string; numeric: number; status: number }> = {
  invalid_input: { code: "INVALID_INPUT", numeric: 10100, status: 400 },
  invalid_repo_name: { code: "INVALID_REPO_NAME", numeric: 10101, status: 400 },
  invalid_ttl: { code: "INVALID_TTL", numeric: 10103, status: 400 },
  invalid_url: { code: "INVALID_URL", numeric: 10104, status: 400 },
  branch_not_found: { code: "BRANCH_NOT_FOUND", numeric: 10105, status: 404 },
  not_found: { code: "NOT_FOUND", numeric: 10200, status: 404 },
  already_exists: { code: "ALREADY_EXISTS", numeric: 10201, status: 409 },
  fork_failed: { code: "FORK_FAILED", numeric: 10300, status: 400 },
  import_failed: { code: "IMPORT_FAILED", numeric: 10301, status: 400 },
  import_in_progress: { code: "IMPORT_IN_PROGRESS", numeric: 10302, status: 409 },
  fork_in_progress: { code: "FORK_IN_PROGRESS", numeric: 10303, status: 409 },
  create_in_progress: { code: "CREATE_IN_PROGRESS", numeric: 10304, status: 409 },
  memory_limit: { code: "MEMORY_LIMIT", numeric: 10402, status: 413 },
  upstream: { code: "UPSTREAM_UNAVAILABLE", numeric: 10401, status: 502 },
  internal: { code: "INTERNAL_ERROR", numeric: 10400, status: 500 },
};
const _ART_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS artifact_repos(name TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, description TEXT, default_branch TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_push_at TEXT, source TEXT, read_only INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ready')",
  "CREATE TABLE IF NOT EXISTS artifact_refs(repo_id TEXT NOT NULL, name TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (repo_id, name))",
  "CREATE TABLE IF NOT EXISTS artifact_blobs(hash TEXT PRIMARY KEY, size INTEGER NOT NULL, bytes BLOB NOT NULL)",
  "CREATE TABLE IF NOT EXISTS artifact_objects(sha TEXT PRIMARY KEY, type TEXT NOT NULL, size INTEGER NOT NULL, content BLOB NOT NULL)",
  "CREATE TABLE IF NOT EXISTS artifact_tokens(id TEXT PRIMARY KEY, repo_id TEXT NOT NULL, secret_hash TEXT NOT NULL, scope TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS artifact_events(seq INTEGER PRIMARY KEY AUTOINCREMENT, repo_id TEXT NOT NULL, ref TEXT NOT NULL, old TEXT NOT NULL, new TEXT NOT NULL, dedup TEXT NOT NULL UNIQUE, at TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS artifact_cursor(repo_id TEXT PRIMARY KEY, seq INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS artifact_config(key TEXT PRIMARY KEY, value TEXT NOT NULL)",
];

const _ART_TTL_MIN = 60;
const _ART_TTL_MAX = 3153600;
const _ART_TTL_DEFAULT = 86400;
const _ART_CREATE_TTL = 2592000;
const _ART_PUSH_MAX = 1073741824;
const _ART_HOOK_BATCH = 64;
const _ART_HOOK_TIMEOUT_MS = 10000;
const _ART_SWEEP_MS = 60000;

interface _ArtRepo {
  name: string;
  id: string;
  description: string | null;
  default_branch: string;
  created_at: string;
  updated_at: string;
  last_push_at: string | null;
  source: string | null;
  read_only: number;
  status: string;
}

const _artNow = (): { iso: string; unix: number } => {
  const ms = Date.now();
  return { iso: new Date(ms).toISOString().replace(/\.\d+Z$/, "Z"), unix: Math.floor(ms / 1000) };
};

// The host's primitives, the way js/system/r2.ts hashes: `crypto.subtle` is the Worker's,
// while objects hash through `__bless_crypto`. Synchronous, so the store never waits.
const _artSha256Hex = (bytes: Uint8Array): string => {
  const digest = __bless_crypto(bytes, "digest", "SHA-256");
  if (typeof digest !== "string") throw new Error("Cannot compute SHA-256");
  return Uint8Array.fromBase64(digest).toHex();
};

const _artHmacHex = (secret: string, bytes: Uint8Array): string => {
  const mac = __bless_crypto(bytes, "hmac", "SHA-256", new TextEncoder().encode(secret).toBase64());
  if (typeof mac !== "string") throw new Error("Cannot compute HMAC-SHA-256");
  return Uint8Array.fromBase64(mac).toHex();
};

const _artRandomHex = (n: number): string => crypto.getRandomValues(new Uint8Array(n)).toHex();

// Reads the request body up to `max` bytes, refusing past it without ever
// holding more: a chunked POST with no declared length must not buffer the
// whole push in the cell before the cap is checked. Returns `null` past the
// cap, so the caller answers 413 having held at most one chunk over it.
const _artReadCapped = async (request: Request, max: number): Promise<Uint8Array | null> => {
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value as Uint8Array;
      size += chunk.length;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
};

// One synchronous transaction around `work`. Only the store moves here; hashing and
// fetching stay outside, at the async edges.
const _artTx = <T>(ctx: DurableObjectCtx, work: (sql: SqlStorage) => T): T => {
  for (const ddl of _ART_SCHEMA) ctx.storage.sql.exec(ddl);
  return ctx.storage.transactionSync(() => work(ctx.storage.sql));
};

const _artHostFail = (kind: string, message: string): Response => {
  const entry = _ART_CODES[kind] ?? _ART_CODES.internal;
  return Response.json({ code: entry.code, message, numericCode: entry.numeric }, { status: entry.status });
};

const _artGit401 = (): Response => new Response("Unauthorized\n", { status: 401, headers: { "www-authenticate": _ART_GIT_REALM } });

// A presented token: `art_v2_<id>_<40hex secret>` with an optional `?expires=<unix>`
// the mint appends. The id selects the row, the secret hash authenticates it, and a
// presented expiry must match the stored one, so a tampered lifetime fails closed.
const _artParseToken = (raw: string): { id: string; secret: string; expires: number | null } | null => {
  const m = /^art_v2_([^_]+)_([0-9a-f]{40})(?:\?expires=(\d+))?$/.exec(raw.trim());
  if (!m) return null;
  return { id: m[1] as string, secret: m[2] as string, expires: m[3] === undefined ? null : Number(m[3]) };
};

interface _ArtAuth {
  operator: boolean;
  scope: string | null;
}

// The credential front forwarded, or the marker it set: operator first, else the
// per-repo token looked up by id and compared by hash. Unknown and expired tokens,
// and tokens naming another repository, all answer the same 401.
const _artAuthorize = async (
  ctx: DurableObjectCtx, headers: Headers, repoId: string | null,
): Promise<_ArtAuth | Response> => {
  if (headers.get(_ART_OPERATOR) === "1") return { operator: true, scope: "write" };
  const raw = headers.get("authorization");
  if (raw === null) return _artGit401();
  let presented = raw.startsWith("Bearer ") ? raw.slice("Bearer ".length) : null;
  if (presented === null) {
    const m = /^[Bb]asic (.+)$/.exec(raw);
    if (!m) return _artGit401();
    let text = "";
    try {
      text = new TextDecoder().decode(Uint8Array.fromBase64(m[1] as string));
    } catch {
      return _artGit401();
    }
    const colon = text.indexOf(":");
    presented = colon < 0 ? null : text.slice(colon + 1);
  }
  if (presented === null || presented === "") return _artGit401();
  const parsed = _artParseToken(presented);
  if (parsed === null) return _artGit401();
  const rows = _artTx(ctx, (sql) => sql.exec("SELECT * FROM artifact_tokens WHERE id = ?", parsed.id).toArray());
  const token = rows[0] as unknown as { repo_id?: unknown; secret_hash?: unknown; scope?: unknown; expires_at?: unknown } | undefined;
  if (!token || typeof token.secret_hash !== "string" || typeof token.scope !== "string" || typeof token.expires_at !== "number") {
    return _artGit401();
  }
  if (repoId !== null && token.repo_id !== repoId) return _artGit401();
  if (parsed.expires !== null && parsed.expires !== token.expires_at) return _artGit401();
  if (_artNow().unix >= token.expires_at) return _artGit401();
  const hash = _artSha256Hex(new TextEncoder().encode(parsed.secret));
  if (hash !== token.secret_hash) return _artGit401();
  return { operator: false, scope: token.scope };
};

const _artGetRepo = (ctx: DurableObjectCtx, name: string): _ArtRepo | null =>
  _artTx(ctx, (sql) => {
    const rows = sql.exec("SELECT * FROM artifact_repos WHERE name = ?", name).toArray();
    return (rows[0] as unknown as _ArtRepo | undefined) ?? null;
  });

const _artRefs = (ctx: DurableObjectCtx, repoId: string): { sha: string; name: string }[] =>
  _artTx(ctx, (sql) =>
    sql.exec("SELECT name, hash FROM artifact_refs WHERE repo_id = ? ORDER BY name", repoId).toArray().map((r) => ({
      sha: String((r as Record<string, unknown>).hash),
      name: String((r as Record<string, unknown>).name),
    })),
  );

const _artObject = (ctx: DurableObjectCtx, sha: string): { type: string; content: Uint8Array } | null =>
  _artTx(ctx, (sql) => {
    const rows = sql.exec("SELECT type, content FROM artifact_objects WHERE sha = ?", sha).toArray();
    const row = rows[0] as unknown as { type?: unknown; content?: unknown } | undefined;
    if (!row || typeof row.type !== "string") return null;
    return { type: row.type, content: new Uint8Array(row.content as ArrayBuffer) };
  });

// The closure of `wants`: commits, their trees (recursively) and tags, every object
// whole. Missing objects fail the request; the client asked for what it advertised.
const _artClosure = (ctx: DurableObjectCtx, wants: string[]): { sha: string; type: string; content: Uint8Array }[] => {
  const seen = new Set<string>();
  const out: { sha: string; type: string; content: Uint8Array }[] = [];
  const queue: string[] = [...wants];
  const have = (sha: string): { type: string; content: Uint8Array } | null => {
    const found = _artObject(ctx, sha);
    return found;
  };
  while (queue.length > 0) {
    const sha = queue.pop() as string;
    if (seen.has(sha)) continue;
    seen.add(sha);
    const obj = have(sha) ?? _gitFail(`unknown object ${sha}`);
    out.push({ sha, type: obj.type, content: obj.content });
    if (obj.type === "commit") {
      const info = _parseCommit(obj.content);
      queue.push(info.tree);
      for (const parent of info.parents) queue.push(parent);
    } else if (obj.type === "tree") {
      for (const entry of _parseTree(obj.content)) {
        if (entry.kind === "tree" || entry.kind === "blob") queue.push(entry.hash);
      }
    } else if (obj.type === "tag") {
      queue.push(_parseTag(obj.content).object);
    }
  }
  return out;
};

// Whether `old` is reachable from `new` by walking commit parents, bounded so a deep
// history cannot hold the turn. Tag targets resolve one step; anything else is exact.
const _artIsAncestor = (
  ctx: DurableObjectCtx, old: string, next: string,
  have: ((sha: string) => { type: string; content: Uint8Array } | null) | null = null,
): boolean => {
  if (old === next) return true;
  const lookup = have ?? ((sha: string) => _artObject(ctx, sha));
  const seen = new Set<string>([next]);
  const queue = [next];
  for (let steps = 0; queue.length > 0 && steps < 100000; steps++) {
    const sha = queue.pop() as string;
    const obj = lookup(sha);
    if (obj === null) return false;
    if (obj.type === "tag") {
      const target = _parseTag(obj.content).object;
      if (target === old) return true;
      if (!seen.has(target)) { seen.add(target); queue.push(target); }
      continue;
    }
    if (obj.type !== "commit") continue;
    for (const parent of _parseCommit(obj.content).parents) {
      if (parent === old) return true;
      if (!seen.has(parent)) { seen.add(parent); queue.push(parent); }
    }
  }
  return false;
};

const _artPeeled = (ctx: DurableObjectCtx, sha: string, name: string): string | null => {
  if (!name.startsWith("refs/tags/")) return null;
  const obj = _artObject(ctx, sha);
  if (obj === null || obj.type !== "tag") return null;
  try {
    return _parseTag(obj.content).object;
  } catch {
    return null;
  }
};

// --- git ---------------------------------------------------------------------------

const _artServeGit = async (ctx: DurableObjectCtx, repo: string, action: string, request: Request): Promise<Response> => {
  const headers = request.headers;
  const row = _artGetRepo(ctx, repo);
  // Pre-metadata and uniform: existence, readiness and the credential all collapse
  // to the same challenge, so nothing spells whether the repository is there.
  if (row === null || row.status !== "ready") return _artGit401();
  const auth = await _artAuthorize(ctx, headers, row.id);
  if (auth instanceof Response) return auth;
  const refs = _artRefs(ctx, row.id);
  const head = `refs/heads/${row.default_branch}`;
  const v2 = (headers.get("git-protocol") ?? "").trim() === "version=2";
  if (action === "info-refs") {
    const service = new URL(request.url).searchParams.get("service") ?? "";
    if (service === "git-upload-pack") {
      if (v2) {
        return new Response(_advertiseV2(), {
          headers: { "content-type": "application/x-git-upload-pack-advertisement" },
        });
      }
      return new Response(_advertiseUpload(refs, head), {
        headers: { "content-type": "application/x-git-upload-pack-advertisement" },
      });
    }
    if (service === "git-receive-pack") {
      const peeled = refs.map((r) => ({ ...r, peeled: _artPeeled(ctx, r.sha, r.name) }));
      return new Response(_advertiseReceive(peeled, head), {
        headers: { "content-type": "application/x-git-receive-pack-advertisement" },
      });
    }
    return new Response("dumb HTTP is not served\n", { status: 400 });
  }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const body = await _artReadCapped(request, _ART_PUSH_MAX);
  if (body === null) return new Response(null, { status: 413 });
  if (action === "upload-pack") {
    if (v2) return _artServeV2(ctx, refs, head, body);
    let ask;
    try {
      ask = _parseUploadAsk(body);
    } catch (e) {
      return new Response(String((e as Error).message ?? e) + "\n", { status: 400 });
    }
    let objects;
    try {
      objects = _artClosure(ctx, ask.wants);
    } catch (e) {
      return new Response(String((e as Error).message ?? e) + "\n", { status: 400 });
    }
    return new Response(_nakPack(objects), {
      headers: { "content-type": "application/x-git-upload-pack-result" },
    });
  }
  if (action === "receive-pack") {
    if (auth.scope !== "write") return _artGit401();
    if (row.read_only !== 0 && !auth.operator) return _artGit401();
    let ask;
    try {
      ask = _parseReceiveAsk(body);
    } catch (e) {
      return new Response(String((e as Error).message ?? e) + "\n", { status: 400 });
    }
    // The policy rides one header and only binds the operator grant; tokens push
    // fast-forward either way. An unknown policy value fails the whole push.
    const policyRaw = (headers.get(_ART_POLICY) ?? "").trim();
    if (auth.operator && policyRaw !== "" && policyRaw !== "fast-forward" && policyRaw !== "any") {
      return _artHostFail("invalid_input", `unknown push policy ${JSON.stringify(policyRaw)}`);
    }
    const generous = auth.operator && policyRaw === "any";
    // The pack parses before any policy check: ancestry walks the new commits, which
    // are not in the store yet, so the walk reads the pack first and the store second.
    // A corrupt pack refuses every command, and nothing refused is ever stored.
    let parsed: { sha: string; type: string; content: Uint8Array }[] = [];
    // A delete-only push carries commands and no pack: there is nothing to resolve.
    const needsPack = ask.commands.some((c) => c.new !== _ART_ZERO);
    try {
      if (needsPack) parsed = _resolveDeltas(body.subarray(ask.packAt), (sha) => _artObject(ctx, sha));
    } catch (e) {
      return new Response(_artReport(ask.reportStatus, [], ask.commands.map((c) => ({ ref: c.ref, reason: String((e as Error).message ?? e) }))), {
        headers: { "content-type": "application/x-git-receive-pack-result" },
      });
    }
    const have = (sha: string): { type: string; content: Uint8Array } | null =>
      parsed.find((o) => o.sha === sha) ?? _artObject(ctx, sha);
    const byName = new Map(refs.map((r) => [r.name, r.sha]));
    const oks: { ref: string }[] = [];
    const ngs: { ref: string; reason: string }[] = [];
    for (const cmd of ask.commands) {
      if (cmd.ref === "" || cmd.ref.startsWith("-") || cmd.ref.includes(" ") || cmd.ref.includes("\n")) {
        ngs.push({ ref: cmd.ref, reason: "invalid ref name" });
        continue;
      }
      const current = byName.get(cmd.ref) ?? _ART_ZERO;
      if (cmd.new === _ART_ZERO) {
        if (current === _ART_ZERO) {
          ngs.push({ ref: cmd.ref, reason: "ref does not exist" });
        } else if (!generous) {
          ngs.push({ ref: cmd.ref, reason: "deletion is not allowed" });
        } else {
          oks.push({ ref: cmd.ref });
        }
        continue;
      }
      if (!/^[0-9a-f]{40}$/.test(cmd.new)) {
        ngs.push({ ref: cmd.ref, reason: "invalid object id" });
        continue;
      }
      if (current === _ART_ZERO) {
        oks.push({ ref: cmd.ref });
        continue;
      }
      if (current === cmd.new) {
        oks.push({ ref: cmd.ref });
        continue;
      }
      if (cmd.old !== _ART_ZERO && cmd.old !== current) {
        ngs.push({ ref: cmd.ref, reason: "stale base" });
        continue;
      }
      if (!generous && !_artIsAncestor(ctx, current, cmd.new, have)) {
        ngs.push({ ref: cmd.ref, reason: "non-fast-forward" });
        continue;
      }
      oks.push({ ref: cmd.ref });
    }
    if (oks.length > 0) {
      // Every updated ref must point at a pushed commit (tags only move tags, and
      // only to pushed tags); otherwise the ref update is refused, not stored.
      const pushed = new Set(parsed.map((o) => o.sha));
      const okRefs = new Set(oks.map((o) => o.ref));
      for (let i = oks.length - 1; i >= 0; i--) {
        const ref = oks[i]?.ref as string;
        const cmd = ask.commands.find((c) => c.ref === ref) as { old: string; new: string; ref: string };
        if (cmd.new !== _ART_ZERO && !pushed.has(cmd.new)) {
          oks.splice(i, 1);
          ngs.push({ ref, reason: "object is missing from the pack" });
          continue;
        }
        const obj = cmd.new === _ART_ZERO ? null : parsed.find((o) => o.sha === cmd.new);
        if (obj !== undefined && obj !== null && ref.startsWith("refs/tags/") && obj.type !== "tag") {
          oks.splice(i, 1);
          ngs.push({ ref, reason: "tags point at tags" });
        } else if (obj !== undefined && obj !== null && !ref.startsWith("refs/tags/") && obj.type !== "commit") {
          oks.splice(i, 1);
          ngs.push({ ref, reason: "refs point at commits" });
        }
      }
      void okRefs;
    }
    if (oks.length > 0) {
      const at = _artNow();
      _artTx(ctx, (sql) => {
        for (const obj of parsed) {
          sql.exec("INSERT OR IGNORE INTO artifact_objects(sha, type, size, content) VALUES (?, ?, ?, ?)",
            obj.sha, obj.type, obj.content.length, obj.content);
          sql.exec("INSERT OR IGNORE INTO artifact_blobs(hash, size, bytes) VALUES (?, ?, ?)",
            obj.sha, obj.content.length, obj.content);
        }
        for (const { ref } of oks) {
          const cmd = ask.commands.find((c) => c.ref === ref) as { old: string; new: string; ref: string };
          const current = byName.get(ref) ?? _ART_ZERO;
          if (cmd.new === _ART_ZERO) {
            sql.exec("DELETE FROM artifact_refs WHERE repo_id = ? AND name = ?", row.id, ref);
          } else {
            sql.exec("INSERT INTO artifact_refs(repo_id, name, hash) VALUES (?, ?, ?) ON CONFLICT(repo_id, name) DO UPDATE SET hash = excluded.hash",
              row.id, ref, cmd.new);
          }
          const dedupKey = `${row.id}\x1f${ref}\x1f${current}\x1f${cmd.new}\x1f${at.unix}`;
          sql.exec("INSERT OR IGNORE INTO artifact_events(repo_id, ref, old, new, dedup, at) VALUES (?, ?, ?, ?, ?, ?)",
            row.id, ref, current, cmd.new, dedupKey, at.iso);
        }
        sql.exec("UPDATE artifact_repos SET updated_at = ?, last_push_at = ? WHERE id = ?", at.iso, at.iso, row.id);
      });
      _artHookKick(ctx, headers, row.id);
    }
    return new Response(_artReport(ask.reportStatus, oks, ngs), {
      headers: { "content-type": "application/x-git-receive-pack-result" },
    });
  }
  return new Response(null, { status: 404 });
};

// One v2 upload-pack command: ls-refs answers the selected refs, fetch answers the
//closure pack of its wants. Anything else is a 400: there is nothing else to ask for.
const _artServeV2 = (ctx: DurableObjectCtx, refs: { sha: string; name: string }[], head: string, body: Uint8Array): Response => {
  let ask;
  try {
    ask = _parseV2Ask(body);
  } catch (e) {
    return new Response(String((e as Error).message ?? e) + "\n", { status: 400 });
  }
  const result = "application/x-git-upload-pack-result";
  if (ask.command === "ls-refs") {
    const opts = { symrefs: false, peel: false, unborn: false, prefixes: [] as string[] };
    for (const arg of ask.args) {
      if (arg === "symrefs") opts.symrefs = true;
      else if (arg === "peel") opts.peel = true;
      else if (arg === "unborn") opts.unborn = true;
      else if (arg.startsWith("ref-prefix ")) opts.prefixes.push(arg.slice("ref-prefix ".length));
    }
    const peeled = refs.map((r) => ({ ...r, peeled: _artPeeled(ctx, r.sha, r.name) }));
    return new Response(_lsRefs(peeled, head, opts), { headers: { "content-type": result } });
  }
  if (ask.command === "fetch") {
    const wants: string[] = [];
    const haves: string[] = [];
    let done = false;
    for (const arg of ask.args) {
      if (arg.startsWith("want ")) {
        const sha = arg.slice("want ".length).trim();
        if (!/^[0-9a-f]{40}$/.test(sha)) return new Response(`bad want ${sha}\n`, { status: 400 });
        wants.push(sha);
      } else if (arg.startsWith("have ")) {
        const sha = arg.slice("have ".length).trim();
        if (/^[0-9a-f]{40}$/.test(sha)) haves.push(sha);
      } else if (arg === "done") {
        done = true;
      }
    }
    if (wants.length === 0) return new Response("no wants\n", { status: 400 });
    let objects;
    try {
      objects = _artClosure(ctx, wants);
    } catch (e) {
      return new Response(String((e as Error).message ?? e) + "\n", { status: 400 });
    }
    // A fetch that negotiates (haves, no done) gets the acknowledgments first: this
    // server narrows nothing and always has the full closure ready, so it ACKs the
    // haves it holds, says ready, and sends the pack in the same response, the way
    // git-http-backend answers a common have. A done (or have-less) fetch takes the
    // packfile section alone.
    if (!done && haves.length > 0) {
      const head = [_pktLine("acknowledgments\n")];
      for (const sha of haves) {
        if (_artObject(ctx, sha) !== null) head.push(_pktLine(`ACK ${sha}\n`));
      }
      head.push(_pktLine("ready\n"));
      head.push(_pktDelim());
      return new Response(_concat([...head, _packfilePack(objects)]), { headers: { "content-type": result } });
    }
    return new Response(_packfilePack(objects), { headers: { "content-type": result } });
  }
  return new Response(`unknown command ${ask.command}\n`, { status: 400 });
};

const _artReport = (reportStatus: boolean, oks: { ref: string }[], ngs: { ref: string; reason: string }[]): Uint8Array => {
  void reportStatus;
  // The flush terminates the status: without it git holds the connection open waiting
  // for more lines, and the push hangs after an answered POST.
  const lines = ["unpack ok\n", ...oks.map((o) => `ok ${o.ref}\n`), ...ngs.map((o) => `ng ${o.ref} ${o.reason}\n`)];
  return _concat([...lines.map(_pktLine), _pktFlush()]);
};

// --- webhook pump ----------------------------------------------------------------------

// Front forwards the boot's webhook pair on every git push; the last pair seen is the
// configuration the alarm sweep delivers with.
const _artHookKick = (ctx: DurableObjectCtx, headers: Headers, repoId: string): void => {
  const url = headers.get(_ART_HOOK_URL) ?? "";
  const secret = headers.get(_ART_HOOK_SECRET) ?? "";
  try {
    if (url !== "" && secret !== "") {
      _artTx(ctx, (sql) => {
        sql.exec("INSERT INTO artifact_config(key, value) VALUES ('webhook_url', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", url);
        sql.exec("INSERT INTO artifact_config(key, value) VALUES ('webhook_secret', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", secret);
      });
    }
    void repoId;
    ctx.waitUntil(_artHookDrain(ctx).catch(() => {}));
    ctx.storage.setAlarm(Date.now() + _ART_SWEEP_MS).catch(() => {});
  } catch {
    // Delivery is best-effort: a push that stored must still answer ok.
  }
};

const _artHookConfig = (ctx: DurableObjectCtx): { url: string; secret: string } | null => {
  try {
    return _artTx(ctx, (sql) => {
      const rows = sql.exec("SELECT key, value FROM artifact_config WHERE key IN ('webhook_url', 'webhook_secret')").toArray();
      const got: Record<string, string> = {};
      for (const r of rows) got[String((r as Record<string, unknown>).key)] = String((r as Record<string, unknown>).value);
      if (!got.webhook_url || !got.webhook_secret) return null;
      if (!got.webhook_url.startsWith("http://") && !got.webhook_url.startsWith("https://")) return null;
      return { url: got.webhook_url, secret: got.webhook_secret };
    });
  } catch {
    return null;
  }
};

interface _ArtEvent {
  seq: number;
  ref: string;
  old: string;
  new: string;
  dedup: string;
}

const _artPending = (ctx: DurableObjectCtx, repoId: string, limit: number): { events: _ArtEvent[]; cursor: number } => {
  try {
    return _artTx(ctx, (sql) => {
      const cur = sql.exec("SELECT seq FROM artifact_cursor WHERE repo_id = ?", repoId).toArray();
      const from = cur.length > 0 ? Number((cur[0] as Record<string, unknown>).seq) : 0;
      const rows = sql.exec("SELECT seq, ref, old, new, dedup FROM artifact_events WHERE repo_id = ? AND seq > ? ORDER BY seq LIMIT ?",
        repoId, from, limit).toArray();
      return {
        events: rows.map((r) => {
          const v = r as Record<string, unknown>;
          return { seq: Number(v.seq), ref: String(v.ref), old: String(v.old), new: String(v.new), dedup: String(v.dedup) };
        }),
        cursor: from,
      };
    });
  } catch {
    return { events: [], cursor: 0 };
  }
};

// Deliver one batch per repository: `{delivery, from_seq, cursor, events}` of at most
// 64 events, signed over the exact bytes. The cursor advances on a 2xx only; anything
// else stays for the next alarm, and the secret never leaves the HMAC.
const _artHookDrain = async (ctx: DurableObjectCtx): Promise<void> => {
  const config = _artHookConfig(ctx);
  if (config === null) return;
  let repos: string[] = [];
  try {
    repos = _artTx(ctx, (sql) => sql.exec("SELECT DISTINCT repo_id FROM artifact_events").toArray()
      .map((r) => String((r as Record<string, unknown>).repo_id)));
  } catch {
    return;
  }
  for (const repoId of repos) {
    const { events, cursor } = _artPending(ctx, repoId, _ART_HOOK_BATCH);
    if (events.length === 0) continue;
    const last = events[events.length - 1]?.seq as number;
    const envelope = { from_seq: cursor, cursor: last, events };
    const body = new TextEncoder().encode(JSON.stringify(envelope));
    const delivery = _artSha256Hex(body);
    const signature = _artHmacHex(config.secret, body);
    const payload = new TextEncoder().encode(JSON.stringify({ delivery, ...envelope }));
    let ok = false;
    try {
      const res = await fetch(config.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-artifacts-signature": signature,
          "x-artifacts-delivery": _artSha256Hex(payload),
        },
        body: payload,
        signal: AbortSignal.timeout(_ART_HOOK_TIMEOUT_MS),
      });
      ok = res.status >= 200 && res.status < 300;
    } catch {
      ok = false;
    }
    if (ok) {
      try {
        _artTx(ctx, (sql) => {
          sql.exec("INSERT INTO artifact_cursor(repo_id, seq) VALUES (?, ?) ON CONFLICT(repo_id) DO UPDATE SET seq = excluded.seq", repoId, last);
        });
      } catch {
        // The events stay; the next drain re-sends the batch.
      }
    }
  }
};

// The alarm only sweeps: redeliver whatever the cursor has not yet covered.
const _artifactsAlarm = async (ctx: DurableObjectCtx): Promise<void> => {
  try {
    await _artHookDrain(ctx);
    const more = _artTx(ctx, (sql) => {
      try {
        const rows = sql.exec("SELECT repo_id, seq FROM artifact_cursor").toArray();
        const cursors = new Map(rows.map((r) => [String((r as Record<string, unknown>).repo_id), Number((r as Record<string, unknown>).seq)]));
        const pending = sql.exec("SELECT DISTINCT repo_id FROM artifact_events").toArray()
          .map((r) => String((r as Record<string, unknown>).repo_id));
        return pending.some((id) => {
          const top = sql.exec("SELECT MAX(seq) AS top FROM artifact_events WHERE repo_id = ?", id).toArray();
          return Number((top[0] as Record<string, unknown>).top ?? 0) > (cursors.get(id) ?? 0);
        });
      } catch {
        return false;
      }
    });
    if (more) await ctx.storage.setAlarm(Date.now() + _ART_SWEEP_MS);
  } catch {
    // Best-effort: the next push re-arms the sweep.
  }
};

// --- host API --------------------------------------------------------------------------

const _artRepoJson = (row: _ArtRepo, namespace: string): Record<string, unknown> => ({
  id: row.id,
  name: row.name,
  description: row.description,
  default_branch: row.default_branch,
  created_at: row.created_at,
  updated_at: row.updated_at,
  last_push_at: row.last_push_at,
  source: row.source,
  read_only: row.read_only !== 0,
  remote: `/git/${namespace}/${row.name}.git`,
});

const _artMintToken = async (
  ctx: DurableObjectCtx, repoId: string, scope: string, ttl: number,
): Promise<{ id: string; token: string; scope: string; expires_at: number; created_at: string }> => {
  const id = _artRandomHex(8);
  const secret = _artRandomHex(20);
  const secretHash = _artSha256Hex(new TextEncoder().encode(secret));
  const at = _artNow();
  const expires = at.unix + ttl;
  _artTx(ctx, (sql) => {
    sql.exec("INSERT INTO artifact_tokens(id, repo_id, secret_hash, scope, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      id, repoId, secretHash, scope, expires, at.iso);
  });
  return { id, token: `art_v2_${id}_${secret}?expires=${expires}`, scope, expires_at: expires, created_at: at.iso };
};

const _artHostTtl = (raw: unknown): number => {
  if (raw === undefined || raw === null) return _ART_TTL_DEFAULT;
  const ttl = typeof raw === "number" ? raw : typeof raw === "string" && raw !== "" ? Number(raw) : NaN;
  if (!Number.isInteger(ttl) || ttl < _ART_TTL_MIN || ttl > _ART_TTL_MAX) return NaN;
  return ttl;
};

const _artServeHost = async (ctx: DurableObjectCtx, rest: string, request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const query = url.searchParams;
  const own = typeof ctx.id === "string" ? ctx.id : (ctx.id.name as string);
  const namespace = own.includes("/") ? own.split("/").slice(1).join("/") : "";
  const segs = rest.split("?")[0]?.split("/") ?? [];
  // `namespaces/<ns>/...`: the namespace names this object; anything else is not ours.
  if (segs[0] !== "namespaces" || segs[1] !== namespace || segs[2] !== "repos") return new Response(null, { status: 404 });
  const parts = segs.slice(3);
  const method = request.method;
  const readJson = async (): Promise<Record<string, unknown>> => {
    try {
      const text = await request.text();
      if (text.trim() === "") return {};
      const json: unknown = JSON.parse(text);
      return json !== null && typeof json === "object" && !Array.isArray(json) ? json as Record<string, unknown> : {};
    } catch {
      return {};
    }
  };
  if (parts.length === 0) {
    if (method === "GET") {
      const limitRaw = query.get("limit");
      const limit = limitRaw === null ? 50 : Number(limitRaw);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        return _artHostFail("invalid_input", "limit must be between 1 and 200");
      }
      const cursorRaw = query.get("cursor") ?? undefined;
      let offset = 0;
      if (cursorRaw !== undefined) {
        try {
          const text = new TextDecoder().decode(Uint8Array.fromBase64(cursorRaw.replaceAll("-", "+").replaceAll("_", "/")));
          const m = /^offset:(\d+)$/.exec(text);
          if (!m) return _artHostFail("invalid_input", "invalid cursor");
          offset = Number(m[1]);
        } catch {
          return _artHostFail("invalid_input", "invalid cursor");
        }
      }
      const rows = _artTx(ctx, (sql) => sql.exec("SELECT * FROM artifact_repos ORDER BY name").toArray() as unknown as _ArtRepo[]);
      const page = rows.slice(offset, offset + limit);
      const out: Record<string, unknown> = { repos: page.map((r) => _artRepoJson(r, namespace)), total: rows.length };
      if (offset + page.length < rows.length) {
        out.cursor = new TextEncoder().encode(`offset:${offset + page.length}`).toBase64().replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
      }
      return Response.json(out);
    }
    if (method === "POST") {
      const input = await readJson();
      const name = input.name;
      if (typeof name !== "string" || name.length < 1 || name.length > 100 || !/^[A-Za-z0-9]/.test(name) || /[^A-Za-z0-9._-]/.test(name.slice(1))) {
        return _artHostFail("invalid_repo_name", `invalid repository name ${JSON.stringify(name)}`);
      }
      const description = input.description === undefined || input.description === null ? null : input.description;
      if (description !== null && typeof description !== "string") {
        return _artHostFail("invalid_input", 'invalid repo options: "description" must be a string');
      }
      const defBranch = input.default_branch === undefined || input.default_branch === null ? "main" : input.default_branch;
      if (typeof defBranch !== "string" || defBranch === "" || defBranch.length > 255) {
        return _artHostFail("invalid_input", `invalid branch name ${JSON.stringify(defBranch)}`);
      }
      const readOnly = input.read_only === undefined ? false : input.read_only;
      if (readOnly !== true && readOnly !== false) {
        return _artHostFail("invalid_input", 'invalid repo options: "readOnly" must be a boolean');
      }
      const id = "repo_" + _artRandomHex(12);
      const at = _artNow();
      try {
        _artTx(ctx, (sql) => {
          sql.exec("INSERT INTO artifact_repos(name, id, description, default_branch, created_at, updated_at, last_push_at, source, read_only, status) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, 'ready')",
            name, id, description, defBranch, at.iso, at.iso, readOnly ? 1 : 0);
        });
      } catch {
        return _artHostFail("already_exists", `repository ${JSON.stringify(name)} already exists`);
      }
      const token = await _artMintToken(ctx, id, "write", _ART_CREATE_TTL);
      _artHookNotify(ctx, { type: "repository.created", repo: name });
      return Response.json({ ..._artRepoJson({ name, id, description, default_branch: defBranch, created_at: at.iso, updated_at: at.iso, last_push_at: null, source: null, read_only: readOnly ? 1 : 0, status: "ready" }, namespace), token: token.token });
    }
    return new Response(null, { status: 405 });
  }
  const [repoName, sub, arg] = parts;
  const repo = _artGetRepo(ctx, repoName as string);
  if (repo === null || repo.status !== "ready") return _artHostFail("not_found", `repository ${JSON.stringify(repoName)} was not found`);
  if (sub === undefined) {
    if (method === "GET") return Response.json(_artRepoJson(repo, namespace));
    if (method === "DELETE") {
      _artTx(ctx, (sql) => {
        sql.exec("DELETE FROM artifact_refs WHERE repo_id = ?", repo.id);
        sql.exec("DELETE FROM artifact_tokens WHERE repo_id = ?", repo.id);
        sql.exec("DELETE FROM artifact_cursor WHERE repo_id = ?", repo.id);
        sql.exec("DELETE FROM artifact_repos WHERE id = ?", repo.id);
      });
      _artHookNotify(ctx, { type: "repository.deleted", repo: repo.name });
      return Response.json({ deleted: true });
    }
    return new Response(null, { status: 405 });
  }
  if (sub === "fork" && method === "POST") {
    const input = await readJson();
    const name = input.name;
    if (typeof name !== "string" || name.length < 1 || name.length > 100 || !/^[A-Za-z0-9]/.test(name) || /[^A-Za-z0-9._-]/.test(name.slice(1))) {
      return _artHostFail("invalid_repo_name", `invalid repository name ${JSON.stringify(name)}`);
    }
    const id = "repo_" + _artRandomHex(12);
    const at = _artNow();
    try {
      _artTx(ctx, (sql) => {
        sql.exec("INSERT INTO artifact_repos(name, id, description, default_branch, created_at, updated_at, last_push_at, source, read_only, status) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 0, 'ready')",
          name, id, typeof input.description === "string" ? input.description : repo.description, repo.default_branch, at.iso, at.iso, `fork:${repo.name}`);
        for (const r of sql.exec("SELECT name, hash FROM artifact_refs WHERE repo_id = ?", repo.id).toArray()) {
          const v = r as Record<string, unknown>;
          sql.exec("INSERT INTO artifact_refs(repo_id, name, hash) VALUES (?, ?, ?)", id, String(v.name), String(v.hash));
        }
      });
    } catch {
      return _artHostFail("already_exists", `repository ${JSON.stringify(name)} already exists`);
    }
    const created = _artGetRepo(ctx, name as string) as _ArtRepo;
    return Response.json(_artRepoJson(created, namespace));
  }
  if (sub === "import-bundle" && method === "POST") {
    const bytes = await _artReadCapped(request, _ART_PUSH_MAX);
    if (bytes === null) return _artHostFail("memory_limit", "bundle is larger than 1 GiB");
    let bundle;
    try {
      bundle = _parseBundle(bytes);
    } catch {
      return _artHostFail("import_failed", "not a v2 git bundle");
    }
    const existing = _artRefs(ctx, repo.id);
    if (existing.length > 0) return _artHostFail("import_failed", "only empty repositories accept a bundle");
    let parsed;
    try {
      parsed = _resolveDeltas(bundle.pack, (sha) => _artObject(ctx, sha));
    } catch {
      return _artHostFail("import_failed", "bundle pack is corrupt or thin");
    }
    const at = _artNow();
    _artTx(ctx, (sql) => {
      for (const obj of parsed) {
        sql.exec("INSERT OR IGNORE INTO artifact_objects(sha, type, size, content) VALUES (?, ?, ?, ?)", obj.sha, obj.type, obj.content.length, obj.content);
        sql.exec("INSERT OR IGNORE INTO artifact_blobs(hash, size, bytes) VALUES (?, ?, ?)", obj.sha, obj.content.length, obj.content);
      }
      for (const ref of bundle.refs) {
        sql.exec("INSERT INTO artifact_refs(repo_id, name, hash) VALUES (?, ?, ?) ON CONFLICT(repo_id, name) DO UPDATE SET hash = excluded.hash", repo.id, ref.name, ref.sha);
      }
      sql.exec("UPDATE artifact_repos SET updated_at = ?, last_push_at = ? WHERE id = ?", at.iso, at.iso, repo.id);
    });
    return Response.json({ imported: bundle.refs.length, objects: parsed.length });
  }
  if (sub === "tokens") {
    if (arg === undefined) {
      if (method === "GET") {
        const rows = _artTx(ctx, (sql) => sql.exec("SELECT id, scope, expires_at, created_at FROM artifact_tokens WHERE repo_id = ?", repo.id).toArray());
        return Response.json({
          tokens: rows.map((r) => {
            const v = r as Record<string, unknown>;
            return { id: String(v.id), scope: String(v.scope), expires_at: Number(v.expires_at), created_at: String(v.created_at) };
          }),
        });
      }
      if (method === "POST") {
        const input = await readJson();
        const scope = input.scope === undefined ? "write" : input.scope;
        if (scope !== "read" && scope !== "write") return _artHostFail("invalid_input", 'scope must be "read" or "write"');
        const ttl = _artHostTtl(input.ttl);
        if (Number.isNaN(ttl)) return _artHostFail("invalid_ttl", "ttl must be between 60 and 3153600 seconds");
        return Response.json(await _artMintToken(ctx, repo.id, scope as string, ttl));
      }
      return new Response(null, { status: 405 });
    }
    if (method === "DELETE") {
      const gone = _artTx(ctx, (sql) => {
        const found = sql.exec("SELECT id FROM artifact_tokens WHERE id = ? AND repo_id = ?", arg, repo.id).toArray();
        if (found.length === 0) return false;
        sql.exec("DELETE FROM artifact_tokens WHERE id = ?", arg);
        return true;
      });
      if (!gone) return _artHostFail("not_found", `token ${JSON.stringify(arg)} was not found`);
      return Response.json({ revoked: true });
    }
    return new Response(null, { status: 405 });
  }
  if (method !== "GET") return new Response(null, { status: 405 });
  if (sub === "refs") {
    const prefix = query.get("prefix") ?? undefined;
    if (prefix !== undefined && (!prefix.startsWith("refs/") || prefix.length > 256)) {
      return _artHostFail("invalid_input", "listRefs prefix must start with refs/");
    }
    const limit = query.get("limit") === null ? 100 : Number(query.get("limit"));
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return _artHostFail("invalid_input", "listRefs limit must be between 1 and 100");
    }
    const rows = _artRefs(ctx, repo.id).filter((r) => prefix === undefined || r.name.startsWith(prefix));
    const headTarget = `refs/heads/${repo.default_branch}`;
    return Response.json({
      head: { target: headTarget, hash: rows.find((r) => r.name === headTarget)?.sha ?? null },
      refs: rows.slice(0, limit).map((r) => ({
        name: r.name,
        short_name: r.name.startsWith("refs/heads/") ? r.name.slice(11) : r.name.startsWith("refs/tags/") ? r.name.slice(10) : r.name,
        kind: r.name.startsWith("refs/heads/") ? "branch" : r.name.startsWith("refs/tags/") ? "tag" : "other",
        hash: r.sha,
        peeled_hash: _artPeeled(ctx, r.sha, r.name),
      })),
    });
  }
  if (sub === "log") {
    const ref = query.get("ref") ?? "HEAD";
    const limit = query.get("limit") === null ? 50 : Number(query.get("limit"));
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      return _artHostFail("invalid_input", "log limit must be between 1 and 1000");
    }
    const start = _artResolveRef(ctx, repo, ref);
    if (start === null) return _artHostFail("branch_not_found", `ref ${JSON.stringify(ref)} was not found`);
    return Response.json({ commits: _artWalk(ctx, start, limit) });
  }
  if (sub === "commits" && typeof arg === "string") {
    if (!/^[0-9a-f]{40}$/.test(arg)) return _artHostFail("invalid_input", `invalid object id ${JSON.stringify(arg)}`);
    const obj = _artObject(ctx, arg);
    if (obj === null || obj.type !== "commit") return _artHostFail("not_found", `commit ${JSON.stringify(arg)} was not found`);
    return Response.json(_artCommitJson(arg, obj.content));
  }
  if (sub === "tree") {
    const ref = query.get("ref") ?? "HEAD";
    const path = (query.get("path") ?? "").replace(/^\/+|\/+$/g, "");
    const tree = _artTreeAt(ctx, repo, ref, path);
    if (tree === null) return _artHostFail("not_found", `path ${JSON.stringify(path || ref)} was not found`);
    return Response.json({ entries: tree });
  }
  if (sub === "blobs" && typeof arg === "string") {
    if (!/^[0-9a-f]{40}$/.test(arg)) return _artHostFail("invalid_input", `invalid object id ${JSON.stringify(arg)}`);
    const obj = _artObject(ctx, arg);
    if (obj === null || obj.type !== "blob") return _artHostFail("not_found", `blob ${JSON.stringify(arg)} was not found`);
    if (obj.content.length > 33554432) return _artHostFail("memory_limit", "blob is larger than 33554432 bytes");
    return Response.json({ hash: arg, size: obj.content.length, base64: obj.content.toBase64() });
  }
  if (sub === "file") {
    const ref = query.get("ref") ?? "HEAD";
    const path = query.get("path") ?? "";
    if (path === "") return _artHostFail("invalid_input", "file requires ref and path");
    const blob = _artFileAt(ctx, repo, ref, path);
    if (blob === null) return _artHostFail("not_found", `file ${JSON.stringify(path)} was not found`);
    if (blob.length > 33554432) return _artHostFail("memory_limit", "file is larger than 33554432 bytes");
    return Response.json({ ref, path, size: blob.length, base64: blob.toBase64() });
  }
  return new Response(null, { status: 404 });
};

const _artResolveRef = (ctx: DurableObjectCtx, repo: _ArtRepo, ref: string): string | null => {
  // Cello resolves through `git rev-parse`, so short branch and tag names work the way
  // they do for git itself: `main` means `refs/heads/main`.
  const refs = _artRefs(ctx, repo.id);
  if (/^[0-9a-f]{40}$/.test(ref)) return _artObject(ctx, ref) === null ? null : ref;
  if (ref === "HEAD") ref = `refs/heads/${repo.default_branch}`;
  return refs.find((r) => r.name === ref)?.sha
    ?? refs.find((r) => r.name === `refs/heads/${ref}`)?.sha
    ?? refs.find((r) => r.name === `refs/tags/${ref}`)?.sha
    ?? null;
};

const _artCommitJson = (sha: string, content: Uint8Array): Record<string, unknown> => {
  const info = _parseCommit(content);
  return {
    hash: sha,
    tree: info.tree,
    parents: info.parents,
    author: { name: info.authorName, email: info.authorEmail, time: info.authoredAt },
    committer: { name: info.committerName, email: info.committerEmail, time: info.committedAt },
    message: info.message,
  };
};

const _artWalk = (ctx: DurableObjectCtx, start: string, limit: number): Record<string, unknown>[] => {
  const out: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const queue = [start];
  while (queue.length > 0 && out.length < limit) {
    const sha = queue.shift() as string;
    if (seen.has(sha)) continue;
    seen.add(sha);
    const obj = _artObject(ctx, sha);
    if (obj === null || obj.type !== "commit") continue;
    const info = _parseCommit(obj.content);
    out.push(_artCommitJson(sha, obj.content));
    queue.push(...info.parents);
  }
  return out;
};

// Entries of the tree at `path` under `ref`: `{mode,name,hash,kind,path}`.
const _artTreeAt = (ctx: DurableObjectCtx, repo: _ArtRepo, ref: string, path: string): Record<string, unknown>[] | null => {
  const start = _artResolveRef(ctx, repo, ref);
  if (start === null) return null;
  const commit = _artObject(ctx, start);
  if (commit === null || commit.type !== "commit") return null;
  let tree = _parseCommit(commit.content).tree;
  if (path !== "") {
    const parts = path.split("/");
    for (const part of parts) {
      const obj = _artObject(ctx, tree);
      if (obj === null || obj.type !== "tree") return null;
      const entry = _parseTree(obj.content).find((e) => e.name === part && e.kind === "tree");
      if (!entry) return null;
      tree = entry.hash;
    }
  }
  const obj = _artObject(ctx, tree);
  if (obj === null || obj.type !== "tree") return null;
  return _parseTree(obj.content).map((e) => ({
    mode: e.mode,
    name: e.name,
    hash: e.hash,
    kind: e.kind,
    path: path === "" ? e.name : `${path}/${e.name}`,
  }));
};

const _artFileAt = (ctx: DurableObjectCtx, repo: _ArtRepo, ref: string, path: string): Uint8Array | null => {
  const parts = path.replace(/^\/+|\/+$/g, "").split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return null;
  const start = _artResolveRef(ctx, repo, ref);
  if (start === null) return null;
  const commit = _artObject(ctx, start);
  if (commit === null || commit.type !== "commit") return null;
  let tree = _parseCommit(commit.content).tree;
  for (let i = 0; i < parts.length; i++) {
    const obj = _artObject(ctx, tree);
    if (obj === null || obj.type !== "tree") return null;
    const entry = _parseTree(obj.content).find((e) => e.name === parts[i]);
    if (!entry) return null;
    if (i === parts.length - 1) {
      if (entry.kind !== "blob") return null;
      const blob = _artObject(ctx, entry.hash);
      return blob !== null && blob.type === "blob" ? blob.content : null;
    }
    if (entry.kind !== "tree") return null;
    tree = entry.hash;
  }
  return null;
};

// A repository lifecycle notice: best-effort, unsigned by a cursor, never blocking.
const _artHookNotify = (ctx: DurableObjectCtx, event: Record<string, unknown>): void => {
  try {
    const config = _artHookConfig(ctx);
    if (config === null) return;
    ctx.waitUntil((async () => {
      try {
        const body = new TextEncoder().encode(JSON.stringify(event));
        await fetch(config.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-artifacts-signature": _artHmacHex(config.secret, body),
            "x-artifacts-delivery": _artSha256Hex(body),
          },
          body: body,
          signal: AbortSignal.timeout(_ART_HOOK_TIMEOUT_MS),
        });
      } catch {
        // Best-effort.
      }
    })().catch(() => {}));
  } catch {
    // Best-effort.
  }
};

// --- binding calls -----------------------------------------------------------------------
// The Worker's own binding reaches the same store through `POST http://artifacts/binding/`
// with a JSON body. The binding grant is the auth: the worker holds the namespace's
// `$D1` stub, so no token travels. Reads stay in js/bindings.ts SQL; writes that need
// the protocol engine (import) land here.

const _artServeBinding = async (ctx: DurableObjectCtx, rest: string, request: Request): Promise<Response> => {
  let input: Record<string, unknown> = {};
  try {
    const text = await request.text();
    input = text.trim() === "" ? {} : JSON.parse(text) as Record<string, unknown>;
  } catch {
    return _artHostFail("invalid_input", "the body must be a JSON object");
  }
  {
    const m = /^repos\/([^/]+)\/import-bundle$/.exec(rest);
    if (m === null) return new Response(null, { status: 404 });
    const name = decodeURIComponent(m[1] as string);
    const encoded = input.bundle;
    if (typeof encoded !== "string" || encoded === "") {
      return _artHostFail("invalid_input", "import requires bundle bytes");
    }
    let bytes: Uint8Array;
    try {
      bytes = Uint8Array.fromBase64(encoded);
    } catch {
      return _artHostFail("invalid_input", "import requires bundle bytes");
    }
    if (bytes.length > _ART_PUSH_MAX) return _artHostFail("memory_limit", "bundle is larger than 1 GiB");
    let parsedBundle;
    try {
      parsedBundle = _parseBundle(bytes);
    } catch {
      return _artHostFail("import_failed", "not a v2 git bundle");
    }
    const repo = _artGetRepo(ctx, name);
    if (repo === null || repo.status !== "ready") return _artHostFail("not_found", `repository ${JSON.stringify(name)} was not found`);
    if (_artRefs(ctx, repo.id).length > 0) return _artHostFail("import_failed", "only empty repositories accept a bundle");
    let parsed;
    try {
      parsed = _resolveDeltas(parsedBundle.pack, (sha) => _artObject(ctx, sha));
    } catch {
      return _artHostFail("import_failed", "bundle pack is corrupt or thin");
    }
    const at = _artNow();
    _artTx(ctx, (sql) => {
      for (const obj of parsed) {
        sql.exec("INSERT OR IGNORE INTO artifact_objects(sha, type, size, content) VALUES (?, ?, ?, ?)", obj.sha, obj.type, obj.content.length, obj.content);
        sql.exec("INSERT OR IGNORE INTO artifact_blobs(hash, size, bytes) VALUES (?, ?, ?)", obj.sha, obj.content.length, obj.content);
      }
      for (const ref of parsedBundle.refs) {
        sql.exec("INSERT INTO artifact_refs(repo_id, name, hash) VALUES (?, ?, ?) ON CONFLICT(repo_id, name) DO UPDATE SET hash = excluded.hash", repo.id, ref.name, ref.sha);
      }
      sql.exec("UPDATE artifact_repos SET updated_at = ?, last_push_at = ? WHERE id = ?", at.iso, at.iso, repo.id);
    });
    return Response.json({ imported: parsedBundle.refs.length, objects: parsed.length });
  }
  return new Response(null, { status: 404 });
};

// --- entry -------------------------------------------------------------------------------

const _artifactsFetch = async (ctx: DurableObjectCtx, request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path.startsWith("/git/")) {
    const parts = path.slice("/git/".length).split("/");
    if (parts.length !== 2) return new Response(null, { status: 404 });
    return _artServeGit(ctx, parts[0] as string, parts[1] as string, request);
  }
  if (path.startsWith("/host/")) return _artServeHost(ctx, path.slice("/host/".length), request);
  if (path.startsWith("/binding/")) return _artServeBinding(ctx, path.slice("/binding/".length), request);
  return new Response(null, { status: 404 });
};
