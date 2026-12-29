class WrappedBinding {}
_setTag(WrappedBinding.prototype, "WrappedBinding");

// What `env` holds, by the `type` that cell/app.blood gives each binding. `value` is its entry in
// wrangler.json, or the variable itself.
const _exportedClass = (name: string): ObjectClass => {
  const Class = _app?.[name];
  if (!_app || !Object.hasOwn(_app, name) || typeof Class !== "function" || !Class.prototype) {
    throw new Error("The main module does not export a Durable Object class " + name);
  }
  return Class as ObjectClass;
};

interface ServiceOptions {
  entrypoint: string;
  props?: string;
}

// The clone belongs to the stub. Each invocation gets its own decoding of it.
const _makeServiceStub = (to: string, entrypoint: string, props?: unknown) => {
  const service: ServiceOptions = { entrypoint };
  if (props !== undefined) service.props = _encode(props);
  const send = async (kind: "scheduled" | "queue", method: string, args: unknown[]): Promise<unknown> => {
    const { head, payload } = await _call((id) => {
      _sendText({ t: "req", id, to, kind, method, ...service }, _encode(args));
    });
    return _decode(await _textOf(head, payload));
  };
  const canceled = "The RPC call was canceled because its promise was disposed.";
  const binding = { $: "service", to, ...service };
  const stub = Object.assign(new Fetcher(binding), {
    scheduled: (options?: { cron?: unknown; scheduledTime?: unknown }): Promise<unknown> => {
      const cron = options?.cron === undefined ? "" : String(options.cron);
      const rawTime = options?.scheduledTime;
      const scheduledTime = rawTime instanceof Date ? rawTime.getTime() : rawTime === undefined ? Date.now() : Number(rawTime);
      const extra = _hasExtraHandlers();
      const run = async (): Promise<unknown> => {
        const result = await send("scheduled", "scheduled", [cron, scheduledTime]);
        return extra ? result : undefined;
      };
      const msg = extra ? "The scheduled() call was canceled because its promise was disposed." : canceled;
      return extra && !_rpcDisposeCancels() ? run() : _disposableCall(run, msg);
    },
  });
  if (_hasExtraHandlers()) {
    const queue = (name: unknown, messages: unknown) => {
      const args = _queueArgs(name, messages);
      const run = () => send("queue", "queue", args);
      return _rpcDisposeCancels() ? _disposableCall(run, "The queue() call was canceled because its promise was disposed.") : run();
    };
    Object.assign(stub, { queue });
  }
  const endpoint = { head: { t: "req", kind: "rpc", to, ...service } };
  return _bindingProxy(_rpcProxy(stub, (name) => _rpcProperty(endpoint, name)), binding);
};

const _mtlsFetcher = (certificateId: string) => ({
  async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const request = _fetchRequest(input, init);
    if (!request.url.startsWith("https://")) throw new TypeError("mTLS requires HTTPS");
    return _fetch("net", request, { certificateId });
  },
});

const _BINDINGS: Record<string, (value: never) => unknown> = {
  mtls: _mtlsFetcher,
  loader: _workerLoader,
  var: (value: unknown): unknown => value,
  oidc_tokens(value: { binding?: unknown; audience?: unknown; alg?: unknown; worker?: unknown; version?: unknown }): unknown {
    const binding = typeof value?.binding === "string" ? value.binding : "oidc_tokens";
    const audience = typeof value?.audience === "string" ? value.audience : "";
    const alg = typeof value?.alg === "string" ? value.alg : "ES256";
    const worker = typeof value?.worker === "string" ? value.worker : "";
    const version = typeof value?.version === "string" ? value.version : "";
    return {
      getToken: async (): Promise<string> => {
        // The host answers JSON, which the engine hands over as a value: no parsing.
        const answer = __blade_oidc("getToken", binding, audience, alg, worker, version);
        if (answer && typeof answer.token === "string") return answer.token;
        throw new Error(
          answer && typeof answer.error === "string" ? `env.${binding}.getToken(): ${answer.error}` : `env.${binding}.getToken() failed`,
        );
      },
    };
  },
  federated_credentials(value: { binding?: unknown }): unknown {
    const binding = typeof value?.binding === "string" ? value.binding : "federated_credentials";
    return {
      // The cell resolves the binding from the Worker's own config, mints
      // the federated JWT, and attaches both for the egress process, which
      // exchanges and signs host-side. The provider answers as-is: a
      // federated binding never follows a redirect.
      fetch: (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const request = _fetchRequest(input, init);
        return _fetch("net", request, { kind: "federated", binding });
      },
    };
  },
  artifacts(value: { binding?: unknown; namespace?: unknown }): unknown {
    const binding = typeof value?.binding === "string" ? value.binding : "artifacts";
    const namespace = typeof value?.namespace === "string" ? value.namespace : "";
    return new Artifacts(_artifactsKey, binding, namespace);
  },
  object({ class_name, script_name }: { class_name: string; script_name: string }): unknown {
    // The program, and with it the class, loads after its environment.
    return new DurableObjectNamespace(class_name, script_name ? undefined : () => _exportedClass(class_name).prototype instanceof DurableObject);
  },
  service({ service, entrypoint, props }: { service: string; entrypoint: string; props: object }): unknown {
    return _makeServiceStub(service ? "service:" + service : _localWorker, entrypoint, props);
  },
};

// Artifacts: Cello's Workers repository surface over Blade's own store. One namespace is one `$D1`
// object (`artifacts/<namespace>`, granted with the binding), and every operation below runs its
// statements in a single D1 batch: one transaction, which is the compare-and-swap that Cello's
// bucket manifests give each repository. Where Cello shells to git for objects, Blade has no git
// protocol yet: content reads validate and resolve against the store and report absence, and the
// writes (push, import, fork) stay for the host-API slice. Tokens and webhooks stay there too, so
// `create` answers without a token and the token methods reject instead of minting nothing.
const _artifactsKey = Symbol("Artifacts");

class ArtifactsError extends Error {
  code: string;
  numericCode: number;
  constructor(error: { message?: unknown; code?: unknown; numericCode?: unknown }) {
    super(typeof error.message === "string" ? error.message : "Artifacts operation failed");
    this.name = "ArtifactsError";
    this.code = typeof error.code === "string" ? error.code : "INTERNAL_ERROR";
    this.numericCode = typeof error.numericCode === "number" ? error.numericCode : 10400;
  }
}

const _artifactsCodes: Record<string, { code: string; numericCode: number }> = {
  invalid_input: { code: "INVALID_INPUT", numericCode: 10100 },
  invalid_repo_name: { code: "INVALID_REPO_NAME", numericCode: 10101 },
  branch_not_found: { code: "BRANCH_NOT_FOUND", numericCode: 10105 },
  not_found: { code: "NOT_FOUND", numericCode: 10200 },
  already_exists: { code: "ALREADY_EXISTS", numericCode: 10201 },
  import_in_progress: { code: "IMPORT_IN_PROGRESS", numericCode: 10302 },
  fork_in_progress: { code: "FORK_IN_PROGRESS", numericCode: 10303 },
  create_in_progress: { code: "CREATE_IN_PROGRESS", numericCode: 10304 },
  memory_limit: { code: "MEMORY_LIMIT", numericCode: 10402 },
  internal: { code: "INTERNAL_ERROR", numericCode: 10400 },
};

const _artifactsError = (kind: string, message: string): ArtifactsError => {
  const code = _artifactsCodes[kind] ?? _artifactsCodes.internal;
  return new ArtifactsError({ message: `${code.code}: ${message}`, code: code.code, numericCode: code.numericCode });
};

// Declared but not served yet: the host-API slice gives these their bodies. They fail closed, so a
// declared binding never hands out a token, a fork, or an import it did not perform.
const _unservedArtifacts = (binding: string, method: string): Error => {
  return new Error(`env.${binding}.${method} is declared but the Artifacts host API is not served yet`);
};

const _isAlnum = (code: number): boolean =>
  (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57);
const _isSlugTail = (code: number): boolean =>
  _isAlnum(code) || code === 46 || code === 95 || code === 45;

const _checkRepoName = (name: unknown): string => {
  if (typeof name !== "string" || name.length < 1 || name.length > 100 || !_isAlnum(name.charCodeAt(0))) {
    throw _artifactsError("invalid_repo_name", `invalid repository name ${JSON.stringify(name)}: start with a letter or digit and use only letters, digits, '.', '_' and '-'`);
  }
  for (let i = 1; i < name.length; i++) {
    if (!_isSlugTail(name.charCodeAt(i))) {
      throw _artifactsError("invalid_repo_name", `invalid repository name ${JSON.stringify(name)}: start with a letter or digit and use only letters, digits, '.', '_' and '-'`);
    }
  }
  return name;
};

const _checkBranchName = (branch: unknown): string => {
  if (typeof branch !== "string" || branch.length === 0 || branch.length > 255) {
    throw _artifactsError("invalid_input", `invalid branch name ${JSON.stringify(branch)}`);
  }
  if (branch === "HEAD" || branch.startsWith("-") || branch.endsWith(".")) {
    throw _artifactsError("invalid_input", `invalid branch name ${JSON.stringify(branch)}`);
  }
  for (let i = 0; i < branch.length; i++) {
    const code = branch.charCodeAt(i);
    if (code < 32 || code === 127 || code === 32 || code === 126 || code === 94 || code === 58 ||
      code === 63 || code === 42 || code === 91 || code === 92) {
      throw _artifactsError("invalid_input", `invalid branch name ${JSON.stringify(branch)}`);
    }
  }
  if (branch.includes("..") || branch.includes("@{")) {
    throw _artifactsError("invalid_input", `invalid branch name ${JSON.stringify(branch)}`);
  }
  for (const component of branch.split("/")) {
    if (component === "" || component.startsWith(".") || component.endsWith(".lock")) {
      throw _artifactsError("invalid_input", `invalid branch name ${JSON.stringify(branch)}`);
    }
  }
  return branch;
};

const _checkOid = (hash: unknown): string => {
  if (typeof hash !== "string" || hash.length !== 40) {
    throw _artifactsError("invalid_input", `invalid object id ${JSON.stringify(hash)}`);
  }
  for (let i = 0; i < 40; i++) {
    const code = hash.charCodeAt(i);
    if (!((code >= 48 && code <= 57) || (code >= 97 && code <= 102))) {
      throw _artifactsError("invalid_input", `invalid object id ${JSON.stringify(hash)}`);
    }
  }
  return hash;
};

const _checkRef = (reference: unknown): string => {
  if (typeof reference !== "string" || reference === "" || reference.startsWith("-")) {
    throw _artifactsError("invalid_input", `invalid ref ${JSON.stringify(reference)}`);
  }
  for (let i = 0; i < reference.length; i++) {
    const code = reference.charCodeAt(i);
    if (code === 0 || code === 10 || code === 13) {
      throw _artifactsError("invalid_input", `invalid ref ${JSON.stringify(reference)}`);
    }
  }
  return reference;
};

const _checkRepoPath = (path: unknown): string => {
  if (typeof path !== "string" || path === "" || path.startsWith("/") || path.endsWith("/")) {
    throw _artifactsError("invalid_input", `invalid repository path ${JSON.stringify(path)}`);
  }
  if (path.includes("\\")) throw _artifactsError("invalid_input", `invalid repository path ${JSON.stringify(path)}`);
  for (let i = 0; i < path.length; i++) {
    if (path.charCodeAt(i) === 0) throw _artifactsError("invalid_input", `invalid repository path ${JSON.stringify(path)}`);
  }
  for (const component of path.split("/")) {
    if (component === "" || component === "." || component === "..") {
      throw _artifactsError("invalid_input", `invalid repository path ${JSON.stringify(path)}`);
    }
  }
  return path;
};

const _ARTIFACTS_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS artifact_repos(name TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, description TEXT, default_branch TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_push_at TEXT, source TEXT, read_only INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'ready')",
  "CREATE TABLE IF NOT EXISTS artifact_refs(repo_id TEXT NOT NULL, name TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (repo_id, name))",
  "CREATE TABLE IF NOT EXISTS artifact_blobs(hash TEXT PRIMARY KEY, size INTEGER NOT NULL, bytes BLOB NOT NULL)",
];

const _ARTIFACTS_LIST_DEFAULT = 50;
const _ARTIFACTS_LIST_MAX = 200;
const _ARTIFACTS_REFS_MAX = 100;
const _ARTIFACTS_TREE_MAX = 1000;
const _ARTIFACTS_TREE_DEPTH_MAX = 64;
const _ARTIFACTS_CONTENT_MAX = 33554432;

const _b64urlEncode = (text: string): string =>
  btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const _b64urlDecode = (cursor: string): string => {
  const padded = cursor.replaceAll("-", "+").replaceAll("_", "/");
  return atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
};

const _listCursor = (offset: number): string => _b64urlEncode(`offset:${offset}`);
const _decodeListCursor = (cursor: unknown): number => {
  if (cursor === undefined) return 0;
  if (typeof cursor !== "string") throw _artifactsError("invalid_input", "invalid cursor");
  let text = "";
  try { text = _b64urlDecode(cursor); } catch { throw _artifactsError("invalid_input", "invalid cursor"); }
  const offset = text.startsWith("offset:") ? Number(text.slice("offset:".length)) : NaN;
  if (!Number.isInteger(offset) || offset < 0) throw _artifactsError("invalid_input", "invalid cursor");
  return offset;
};

const _refsCursor = (prefix: string, offset: number): string =>
  _b64urlEncode(JSON.stringify({ prefix, offset }));
const _decodeRefsCursor = (cursor: unknown, prefix: string): number => {
  if (cursor === undefined) return 0;
  if (typeof cursor !== "string") throw _artifactsError("invalid_input", "invalid listRefs cursor");
  let value: { prefix?: unknown; offset?: unknown } = {};
  try { value = JSON.parse(_b64urlDecode(cursor)); } catch { throw _artifactsError("invalid_input", "invalid listRefs cursor"); }
  if (typeof value !== "object" || value === null || value.prefix !== prefix) {
    throw _artifactsError("invalid_input", "invalid listRefs cursor");
  }
  const rawOffset: unknown = value.offset;
  if (typeof rawOffset !== "number" || !Number.isInteger(rawOffset) || rawOffset < 0) {
    throw _artifactsError("invalid_input", "invalid listRefs cursor");
  }
  return rawOffset;
};

const _decodeTreeCursor = (cursor: string): { tree: string; offset: number; recursive: boolean; maxDepth: number; path: string } => {
  let value: { tree?: unknown; offset?: unknown; recursive?: unknown; maxDepth?: unknown; path?: unknown } = {};
  try { value = JSON.parse(_b64urlDecode(cursor)); } catch { throw _artifactsError("invalid_input", "invalid tree cursor"); }
  if (typeof value !== "object" || value === null) throw _artifactsError("invalid_input", "invalid tree cursor");
  const rawTree: unknown = value.tree;
  if (typeof rawTree !== "string") throw _artifactsError("invalid_input", "invalid tree cursor");
  const tree = _checkOid(rawTree);
  const rawOffset: unknown = value.offset;
  if (typeof rawOffset !== "number" || !Number.isInteger(rawOffset) || rawOffset < 0) {
    throw _artifactsError("invalid_input", "invalid tree cursor");
  }
  const rawDepth: unknown = value.maxDepth;
  if (typeof rawDepth !== "number" || !Number.isInteger(rawDepth) ||
    rawDepth < 1 || rawDepth > _ARTIFACTS_TREE_DEPTH_MAX) {
    throw _artifactsError("invalid_input", "invalid tree cursor");
  }
  const rawPath: unknown = value.path;
  const path = typeof rawPath === "string" ? rawPath : "";
  if (path !== "") _checkRepoPath(path);
  return { tree, offset: rawOffset, recursive: value.recursive === true, maxDepth: rawDepth, path };
};

interface _ArtifactRow {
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

const _artifactNow = (): { iso: string; unix: number } => {
  const ms = Date.now();
  return { iso: new Date(ms).toISOString().replace(/\.\d+Z$/, "Z"), unix: Math.floor(ms / 1000) };
};

const _artifactNewId = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return "repo_" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
};

const _progressError = (status: string): never => {
  if (status === "creating") throw _artifactsError("create_in_progress", "repository is still being created");
  if (status === "importing") throw _artifactsError("import_in_progress", "repository is still being imported");
  if (status === "forking") throw _artifactsError("fork_in_progress", "repository is still being forked");
  throw _artifactsError("internal", `unknown repository status ${JSON.stringify(status)}`);
};

const _requireRow = (row: _ArtifactRow | null, name: string): _ArtifactRow => {
  if (row === null) throw _artifactsError("not_found", `repository ${JSON.stringify(name)} was not found`);
  if (row.status !== "ready") throw _progressError(row.status);
  return row;
};

class Artifacts {
  #binding: string;
  #namespace: string;
  #db: D1Database;
  constructor(key: symbol, binding: string, namespace: string) {
    if (key !== _artifactsKey) throw new TypeError("Illegal constructor");
    this.#binding = binding;
    this.#namespace = namespace;
    const stub = _systemStub("$D1", `artifacts/${namespace}`, ["query", "script", "dump"]);
    this.#db = new D1Database(stub);
  }
  #schema(): D1PreparedStatement[] {
    return _ARTIFACTS_SCHEMA.map((sql) => this.#db.prepare(sql));
  }
  async create(name: unknown, opts?: unknown): Promise<unknown> {
    const repo = _checkRepoName(name);
    const options = opts === undefined ? {} : opts;
    if (typeof options !== "object" || options === null) {
      throw _artifactsError("invalid_input", "invalid repo options");
    }
    const { description = null, setDefaultBranch, readOnly = false } = options as {
      description?: unknown; setDefaultBranch?: unknown; readOnly?: unknown;
    };
    if (description !== null && typeof description !== "string") {
      throw _artifactsError("invalid_input", 'invalid repo options: "description" must be a string');
    }
    const defBranch = setDefaultBranch == null ? "main" : _checkBranchName(setDefaultBranch);
    if (readOnly !== false && readOnly !== true) {
      throw _artifactsError("invalid_input", 'invalid repo options: "readOnly" must be a boolean');
    }
    const existing = await this.#db.batch([
      ...this.#schema(),
      this.#db.prepare("SELECT * FROM artifact_repos WHERE name = ?").bind(repo),
    ]);
    const row = (existing.at(-1) as D1Result).results[0] as unknown as _ArtifactRow | undefined;
    if (row !== undefined) {
      if (row.status !== "ready") throw _progressError(row.status);
      throw _artifactsError("already_exists", `repository ${JSON.stringify(repo)} already exists`);
    }
    const id = _artifactNewId();
    const at = _artifactNow();
    try {
      await this.#db.batch([
        this.#db.prepare(
          "INSERT INTO artifact_repos(name, id, description, default_branch, created_at, updated_at, last_push_at, source, read_only, status) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, 'ready')",
        ).bind(repo, id, description, defBranch, at.iso, at.iso, readOnly ? 1 : 0),
      ]);
    } catch (e) {
      if (/unique|primary key|constraint/i.test((e as Error)?.message ?? "")) {
        throw _artifactsError("already_exists", `repository ${JSON.stringify(repo)} already exists`);
      }
      throw e;
    }
    return {
      id,
      name: repo,
      description,
      default_branch: defBranch,
      remote: `/git/${this.#namespace}/${repo}.git`,
    };
  }
  async get(name: unknown): Promise<ArtifactsRepo> {
    const repo = _checkRepoName(name);
    const answers = await this.#db.batch([
      ...this.#schema(),
      this.#db.prepare("SELECT * FROM artifact_repos WHERE name = ?").bind(repo),
    ]);
    const row = (answers.at(-1) as D1Result).results[0] as unknown as _ArtifactRow | undefined ?? null;
    _requireRow(row, repo);
    return new ArtifactsRepo(_artifactsKey, this.#binding, this.#namespace, repo, this.#db);
  }
  async list(opts?: unknown): Promise<unknown> {
    const options = (typeof opts === "object" && opts !== null ? opts : {}) as { limit?: unknown; cursor?: unknown };
    const rawLimit = options.limit;
    const limit = typeof rawLimit === "number" && Number.isInteger(rawLimit) ? rawLimit : _ARTIFACTS_LIST_DEFAULT;
    if (limit < 1 || limit > _ARTIFACTS_LIST_MAX) {
      throw _artifactsError("invalid_input", `limit must be between 1 and ${_ARTIFACTS_LIST_MAX}`);
    }
    const offset = _decodeListCursor(typeof options.cursor === "string" || options.cursor === undefined ? options.cursor : undefined);
    const answers = await this.#db.batch([
      ...this.#schema(),
      this.#db.prepare("SELECT * FROM artifact_repos ORDER BY name"),
    ]);
    const rows = (answers.at(-1) as D1Result).results as unknown as _ArtifactRow[];
    const page = rows.slice(offset, offset + (limit as number));
    const out: Record<string, unknown> = {
      repos: page.map((row) => ({
        id: row.id,
        name: row.name,
        description: row.description,
        default_branch: row.default_branch,
        created_at: row.created_at,
        updated_at: row.updated_at,
        last_push_at: row.last_push_at,
        source: row.source,
        read_only: row.read_only !== 0,
        status: row.status === "ready" ? "ready" : row.status === "forking" ? "forking" : "importing",
      })),
      total: rows.length,
    };
    if (offset + page.length < rows.length && page.length > 0) out.cursor = _listCursor(offset + page.length);
    return out;
  }
  async import(_params?: unknown): Promise<never> {
    throw _unservedArtifacts(this.#binding, "import()");
  }
  async delete(name: unknown): Promise<boolean> {
    const repo = _checkRepoName(name);
    const answers = await this.#db.batch([
      ...this.#schema(),
      this.#db.prepare("SELECT id, status FROM artifact_repos WHERE name = ?").bind(repo),
      this.#db.prepare("DELETE FROM artifact_refs WHERE repo_id IN (SELECT id FROM artifact_repos WHERE name = ?)").bind(repo),
      this.#db.prepare("DELETE FROM artifact_repos WHERE name = ?").bind(repo),
    ]);
    const row = (answers[3] as D1Result).results[0] as unknown as { status?: unknown } | undefined ?? null;
    if (row === null) return false;
    if (row.status !== "ready") throw _progressError(row.status as string);
    return true;
  }
}

class ArtifactsRepo {
  #binding: string;
  #namespace: string;
  #name: string;
  #db: D1Database;
  constructor(key: symbol, binding: string, namespace: string, name: string, db: D1Database) {
    if (key !== _artifactsKey) throw new TypeError("Illegal constructor");
    this.#binding = binding;
    this.#namespace = namespace;
    this.#name = name;
    this.#db = db;
  }
  async #repo(): Promise<_ArtifactRow> {
    const answers = await this.#db.batch([
      ..._ARTIFACTS_SCHEMA.map((sql) => this.#db.prepare(sql)),
      this.#db.prepare("SELECT * FROM artifact_repos WHERE name = ?").bind(this.#name),
    ]);
    const row = (answers.at(-1) as D1Result).results[0] as unknown as _ArtifactRow | undefined ?? null;
    return _requireRow(row, this.#name);
  }
  async info(): Promise<unknown> {
    const row = await this.#repo();
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      default_branch: row.default_branch,
      created_at: row.created_at,
      updated_at: row.updated_at,
      last_push_at: row.last_push_at,
      source: row.source,
      read_only: row.read_only !== 0,
      remote: `/git/${this.#namespace}/${this.#name}.git`,
    };
  }
  async createToken(_scope?: unknown, _ttl?: unknown): Promise<never> {
    throw _unservedArtifacts(this.#binding, "createToken()");
  }
  async listTokens(): Promise<never> {
    throw _unservedArtifacts(this.#binding, "listTokens()");
  }
  async revokeToken(_tokenOrId?: unknown): Promise<never> {
    throw _unservedArtifacts(this.#binding, "revokeToken()");
  }
  async fork(_name?: unknown, _opts?: unknown): Promise<never> {
    throw _unservedArtifacts(this.#binding, "fork()");
  }
  async log(opts?: unknown): Promise<unknown[]> {
    await this.#repo();
    const options = (typeof opts === "object" && opts !== null ? opts : {}) as { ref?: unknown };
    const ref = typeof options.ref === "string" && options.ref !== "" ? options.ref : "HEAD";
    _checkRef(ref);
    return [];
  }
  async listRefs(opts?: unknown): Promise<unknown> {
    const row = await this.#repo();
    const options = (typeof opts === "object" && opts !== null ? opts : {}) as {
      prefix?: unknown; limit?: unknown; cursor?: unknown;
    };
    const prefix = typeof options.prefix === "string" ? options.prefix : undefined;
    if (prefix !== undefined) {
      if (!prefix.startsWith("refs/")) throw _artifactsError("invalid_input", "listRefs prefix must start with refs/");
      if (prefix.length > 256) throw _artifactsError("invalid_input", "listRefs prefix must be at most 256 UTF-8 bytes");
    }
    const rawLimit = options.limit;
    const limit = typeof rawLimit === "number" && Number.isInteger(rawLimit) ? rawLimit : _ARTIFACTS_REFS_MAX;
    if (limit < 1 || limit > _ARTIFACTS_REFS_MAX) {
      throw _artifactsError("invalid_input", `listRefs limit must be between 1 and ${_ARTIFACTS_REFS_MAX}`);
    }
    const at = _decodeRefsCursor(typeof options.cursor === "string" || options.cursor === undefined ? options.cursor : undefined, prefix ?? "");
    const answers = await this.#db.batch([
      this.#db.prepare("SELECT name, hash FROM artifact_refs WHERE repo_id = ? ORDER BY name").bind(row.id),
    ]);
    const rows = (answers.at(-1) as D1Result).results as unknown as { name: string; hash: string }[];
    const kept = prefix === undefined ? rows : rows.filter((r) => r.name.startsWith(prefix));
    const headTarget = `refs/heads/${row.default_branch}`;
    const headHash = kept.find((r) => r.name === headTarget)?.hash ?? null;
    const page = kept.slice(at, at + limit);
    const out: Record<string, unknown> = {
      head: { target: headTarget, hash: headHash },
      refs: page.map((r) => ({
        name: r.name,
        short_name: r.name.startsWith("refs/heads/")
          ? r.name.slice("refs/heads/".length)
          : r.name.startsWith("refs/tags/")
          ? r.name.slice("refs/tags/".length)
          : r.name,
        kind: r.name.startsWith("refs/heads/") ? "branch" : r.name.startsWith("refs/tags/") ? "tag" : "other",
        hash: r.hash,
        peeled_hash: null,
      })),
    };
    if (at + page.length < kept.length) out.cursor = _refsCursor(prefix ?? "", at + page.length);
    return out;
  }
  async readCommit(hash: unknown): Promise<null> {
    await this.#repo();
    _checkOid(hash);
    return null;
  }
  async readTree(hashOrOpts?: unknown): Promise<null> {
    await this.#repo();
    if (typeof hashOrOpts === "string") {
      _checkOid(hashOrOpts);
      return null;
    }
    const options = (typeof hashOrOpts === "object" && hashOrOpts !== null ? hashOrOpts : {}) as {
      ref?: unknown; path?: unknown; recursive?: unknown; limit?: unknown; maxDepth?: unknown; cursor?: unknown;
    };
    if (typeof options.cursor === "string") {
      _decodeTreeCursor(options.cursor);
      return null;
    }
    _checkRef(typeof options.ref === "string" && options.ref !== "" ? options.ref : "HEAD");
    const trimmed = typeof options.path === "string" ? options.path.replace(/^\/+|\/+$/g, "") : "";
    if (trimmed !== "") _checkRepoPath(trimmed);
    const rawLimit = options.limit;
    const treeLimit = typeof rawLimit === "number" && Number.isInteger(rawLimit) ? rawLimit : _ARTIFACTS_TREE_MAX;
    if (treeLimit < 1 || treeLimit > _ARTIFACTS_TREE_MAX) {
      throw _artifactsError("invalid_input", `readTree limit must be between 1 and ${_ARTIFACTS_TREE_MAX}`);
    }
    const rawDepth = options.maxDepth;
    const treeDepth = typeof rawDepth === "number" && Number.isInteger(rawDepth) ? rawDepth : _ARTIFACTS_TREE_DEPTH_MAX;
    if (treeDepth < 1 || treeDepth > _ARTIFACTS_TREE_DEPTH_MAX) {
      throw _artifactsError("invalid_input", `readTree maxDepth must be between 1 and ${_ARTIFACTS_TREE_DEPTH_MAX}`);
    }
    return null;
  }
  async readBlob(hash: unknown): Promise<Blob | null> {
    await this.#repo();
    _checkOid(hash);
    const answers = await this.#db.batch([
      this.#db.prepare("SELECT size, bytes FROM artifact_blobs WHERE hash = ?").bind(hash),
    ]);
    const found = (answers.at(-1) as D1Result).results[0] as { size?: unknown; bytes?: unknown } | undefined;
    if (found === undefined) return null;
    if (typeof found.size !== "number" || found.size > _ARTIFACTS_CONTENT_MAX) {
      throw _artifactsError("memory_limit", `blob is larger than ${_ARTIFACTS_CONTENT_MAX} bytes`);
    }
    const bytes = found.bytes;
    let view: Uint8Array;
    if (bytes instanceof ArrayBuffer) view = new Uint8Array(bytes);
    else if (Array.isArray(bytes)) view = new Uint8Array(bytes as number[]);
    else throw _artifactsError("internal", "stored blob has an unreadable encoding");
    return new Blob([view], { type: "" });
  }
  async readFile(args?: unknown): Promise<Blob | null> {
    await this.#repo();
    const options = (typeof args === "object" && args !== null ? args : {}) as { ref?: unknown; path?: unknown };
    if (typeof options.ref !== "string" || options.ref === "" || typeof options.path !== "string" || options.path === "") {
      throw _artifactsError("invalid_input", "readFile requires non-empty ref and path");
    }
    _checkRef(options.ref);
    _checkRepoPath(options.path);
    return null;
  }
}
_bindingClass(Artifacts);
_bindingClass(ArtifactsRepo);
if (typeof Symbol.dispose === "symbol") {
  Object.defineProperty(ArtifactsRepo.prototype, Symbol.dispose, { configurable: true, value() {} });
}
if (typeof Symbol.asyncDispose === "symbol") {
  Object.defineProperty(ArtifactsRepo.prototype, Symbol.asyncDispose, { configurable: true, value() {} });
}

// Events the built-in objects send to the worker, by method: `(handlers, ctx, ...args) => result`.
type WorkerEventHandler = (target: WorkerHandlers | null | undefined, ctx: WorkerContext, ...args: unknown[]) => Promise<unknown>;
const _WORKER_EVENTS: Record<string, WorkerEventHandler> = {};
