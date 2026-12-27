<p align="center"><img src="docs/logo.svg" alt="A winged sword with a drop of blood below its tip" height="280"></p>
<h1 align="center">BLADE</h1>
<p align="center"><b>B</b>lood <b>L</b>ang <b>A</b>ctor <b>D</b>urable <b>E</b>xecution</p>

A runtime for Durable Objects, written in [Blood](https://blood-lang.org). Programs run in
[Bless](https://github.com/ryuzcorp/bless), a JavaScript interpreter in Blood too. There is no V8, JavaScriptCore or Bun.

**Proof of concept.** Blood calls itself early pre-alpha and Bless is young. Programs are jailed and
limited, but nobody has audited any of it: run only code you trust, and don't put it on the internet.

## Install

Linux on x86-64 or arm64, with `bwrap` (package `bubblewrap`) and `prlimit` (`util-linux`). With
[mise](https://mise.jdx.dev):

```sh
mise use -g 'github:ryuzcorp/blade[prerelease=true]'
```

Or into `/usr/local/bin` or `~/.local/bin`:

```sh
curl -fsSL https://raw.githubusercontent.com/ryuzcorp/blade/main/scripts/install.sh | sh -s -- --beta
```

Both check the download against the release's `SHA256SUMS`. `gh attestation verify FILE --repo ryuzcorp/blade` shows
that a file was built here. There are only betas so far; both commands ask for the newest. mise takes a release a day
after it came out, unless you name it: `'github:ryuzcorp/blade[prerelease=true]@0.1.0-beta.3'`.

If `bwrap` has "no permissions", the system forbids user namespaces, as Ubuntu 24.04 and containers do. On Ubuntu:
`sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0`. That permits them for every program.

## Run

```sh
blade serve examples/counter             # http://127.0.0.1:8787
curl localhost:8787/increment
```

With `--bucket` you can leave out the directory. Give the bucket its app first with
[`blade deploy`](#more-than-one-machine).

| Option | Default | |
|---|---|---|
| `--env NAME` | top level | Select a named environment for the local app, also on `deploy` |
| `--max-cpu-ms N` | 1000 | Ceiling for a Worker's processor time per turn, 10 to 30000 ms |
| `--max-subrequests N` | 10000 | Ceiling for calls per invocation, up to 10 million |
| `--port N` | 8787 | |
| `--host ADDR` | 127.0.0.1 | The IPv4 address to serve on |
| `--tls-cert FILE` | none | PEM certificate chain, server leaf first (CA certificates cannot be leaves). Requires `--tls-key` |
| `--tls-key FILE` | none | Matching unencrypted PEM private key. Requires `--tls-cert` |
| `--data DIR` | `APP/.blade` | Without a local app, `.blade` in the current directory |
| `--cells N` | 4 | Processes that run the app, 1 to 16. May change between runs |
| `--max-object-bytes N` | 10 GiB | What one object may keep. Then its writes fail with `SQLITE_FULL` |
| `--max-data-bytes N` | 50 GiB | What all objects may keep, each cell an equal part of it |
| `--allow-fetch HOST` | none | A host for `fetch` and client WebSockets, or `*.example.com`, or `*` for all public ones. Repeatable |
| `--allow-connect HOST:PORT` | none | Where programs may open sockets, or `*.example.com:PORT`, `HOST:*`, or `*:*` for all public ones. Repeatable |
| `--ai-endpoint URL` | none | Inference endpoint for Workers with an `ai` binding |
| `--service DIR` | none | Another Worker. `services`, `script_name` and `tail_consumers` refer to the `name` in its config. Repeatable |
| `--bucket s3://NAME[/PREFIX]` | none | Keep all data in this bucket, and share it with every other node that uses it |
| `--endpoint URL` | | Of the S3 server. Needed with `--bucket` |
| `--region NAME` | `AWS_REGION`, or `auto` | |
| `--advertise ADDR:PORT` | 127.0.0.1:8788 | Where the other nodes reach this one |

Without the TLS options, the listener serves plain HTTP/1.1. To serve HTTPS on the same port instead, run

```sh
blade serve examples/counter --tls-cert /etc/blade/fullchain.pem --tls-key /etc/blade/key.pem
```

Keep the key outside the app and service projects (including their esbuild workspaces) and the data directory.
Use a file with no other hard links. Each PEM file may be up to 64 KiB.
After replacing both files, send `SIGHUP` to `blade serve`. New connections use the new certificate.
An invalid pair leaves the old one in use. Existing connections stay open in either case.
Blood's native TLS implementation is unaudited and its authors advise against production use.

Outbound connections try both IPv4 and IPv6. Quote bracketed addresses in the shell, for example
`--allow-fetch '[::1]'` or `--allow-connect '[2001:db8::1]:443'`. To allow a single HTTP or WebSocket port on an
IPv6 host, use `--allow-fetch '[::1]:8080'`. Only an explicit address or `localhost` can allow a private destination.
Wildcards check each DNS answer and each redirect, including the IPv4 address inside an IPv4-mapped IPv6 address.

An app is a directory with JavaScript or TypeScript modules and a `wrangler.json` or `wrangler.jsonc`. A binding without
an id goes by its name. Keys that only concern deploying to Cloudflare have no effect, and any other that BLADE doesn't
know stops the start with its name:

```json
{
  "main": "worker.js",
  "assets": { "directory": "./public", "binding": "ASSETS", "run_worker_first": ["/api/*"] },
  "vars": { "GREETING": "hello" },
  "durable_objects": { "bindings": [{ "name": "ROOMS", "class_name": "Room" }] },
  "kv_namespaces": [{ "binding": "KV", "id": "kv" }],
  "d1_databases": [{ "binding": "DB", "database_id": "db" }],
  "r2_buckets": [{ "binding": "FILES", "bucket_name": "files" }],
  "workflows": [{ "name": "orders", "binding": "ORDERS", "class_name": "Order" }],
  "queues": { "producers": [{ "binding": "JOBS", "queue": "jobs" }], "consumers": [{ "queue": "jobs" }] },
  "triggers": { "crons": ["*/5 * * * *"] }
}
```

Here `/api/*` goes to the Worker. Elsewhere a file in `public` answers first, and the Worker gets what has no file.
It can ask for one itself with `env.ASSETS.fetch(request)`. For just the files, this is the whole `wrangler.json`:

```json
{ "assets": { "directory": "./public" } }
```

### Environments, constants and limits

Both `blade serve app --env prod` and `blade deploy app --env prod --bucket … --endpoint …` select `env.prod`.
A missing environment stops the command. Each `--service` directory uses its own top-level config.

```json
{
  "main": "worker.ts",
  "env": {
    "prod": {
      "vars": { "GREETING": "hello" },
      "define": { "DEBUG": "false", "process.env.MODE": "\"production\"" },
      "limits": { "cpu_ms": 50, "subrequests": 5 }
    }
  }
}
```

As in Wrangler, an environment that says nothing else inherits `main`, the compatibility date and flags, `no_bundle`,
`rules`, assets, triggers and `limits`. It inherits no `vars`, `define`, bindings, queues or tail consumers: give it its own.
Deploy only sends the selected configuration. Its vars and constants are visible to anyone who can read the bucket.
Keep secrets out of them.

Each `define` value is a string containing JSON or an identifier such as `globalThis.VERSION`. Both esbuild and
the built-in module loader substitute identifiers and dotted references in code. The example makes `DEBUG` a boolean
and `process.env.MODE` a string.

A Worker and its objects get 1000 ms per turn and 10000 subrequests per invocation by default. The config takes the
values that Cloudflare takes. Each is capped by the corresponding
`serve` option on each node. A larger ceiling alone leaves the default unchanged. Fetches and binding calls
share the invocation's counter across awaits.

## Workflows

With the `ORDERS` binding above, export the class from the main module. For a class in a different Worker,
add its `script_name` to the binding and give its directory with `--service`.

```js
import { WorkflowEntrypoint } from "cloudflare:workers";

export class Order extends WorkflowEntrypoint {
  async run(event, step) {
    const order = await step.do("record", async () => {
      await this.env.KV.put(event.instanceId, JSON.stringify(event.payload));
      return event.instanceId;
    });
    const payment = await step.waitForEvent("payment", { type: "paid", timeout: "1 day" });
    await step.sleep("settle", "5 minutes");
    return { order, receipt: payment.payload };
  }
}
```

Start an instance with `await env.ORDERS.create({ id, params })`. Omit `id` for a UUID. A later request can
get the same instance with `await env.ORDERS.get(id)`, call `await instance.sendEvent({ type: "paid", payload })`
and read `await instance.status()`. Events can arrive before the wait or while paused. The binding also has
`createBatch([...])` and `deleteBatch(ids)`.

`pause()` and `resume()` keep completed steps. `terminate()` ends the run and `restart()` starts over with the
original input. After a sleep, a retry or a process restart, BLADE calls `run` again and returns saved results
by step name and occurrence. Keep external effects inside `step.do` and make them idempotent. A crash after an
effect but before its result is saved can repeat the effect. Use `NonRetryableError` from `cloudflare:workflows`
to stop retries. Durations take milliseconds or strings like `"5 minutes"`. `step.sleepUntil` takes a Date or
a timestamp in milliseconds.

## Tail Workers

The `shop` Worker sends traces to `observer` with this entry in its `wrangler.json`.

```json
{ "name": "shop", "tail_consumers": [{ "service": "observer" }] }
```

Put `{ "name": "observer" }` in `observer/wrangler.json` and the handler below in `observer/worker.js`.
Run `blade serve shop --service observer`. Pass the same `--service observer` to `blade deploy`.
The directory selects the deployment, so an optional `environment` on a tail consumer is descriptive.
Every name must resolve, and cycles, including a Worker tailing itself, are refused at startup.

```js
export default {
  async tail(events, env, ctx) {
    for (const trace of events) {
      console.log(trace.scriptName, trace.outcome, trace.cpuTime, trace.wallTime);
    }
  }
};
```

A `WorkerEntrypoint` subclass can implement `tail(events)` too. A trace covers a fetch, scheduled event,
queue batch or RPC call, including work passed to `waitUntil`. It includes event metadata, console arguments,
uncaught exceptions and messages published on `node:diagnostics_channel`. Times are in milliseconds.
Sensitive request headers are redacted by default. A tail can call `event.request.getUnredacted()`, so
give this role only to a Worker you trust.

The response goes back without waiting for the tail. Delivery is best effort. Each cell tracks up to 128
invocations and 32 outstanding deliveries. Excess traces are dropped. A trace keeps up to 128 observations
and 64 KiB of their JSON, and sets `truncated` when it omits data.

## Workers AI

Add `"ai": { "binding": "AI" }` to the Worker's `wrangler.json`. Set `BLADE_AI_TOKEN` in the environment of
`blade serve` on each node. Keep it out of the app and its config. For [Workers AI REST](https://developers.cloudflare.com/workers-ai/get-started/rest-api/), give the URL up to `/ai/run`:

```sh
blade serve ./app --ai-endpoint "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/ai/run"
```

```js
const answer = await env.AI.run("@cf/meta/llama-3.1-8b-instruct", { prompt: "What is a Durable Object?" });
```

BLADE appends the model to a URL ending in `/ai/run`, posts the inputs and unwraps the JSON `result`. For an
OpenAI-compatible server, give the full endpoint, such as `http://127.0.0.1:8080/v1/chat/completions`. BLADE posts the
inputs with a `model` field and returns the server's JSON. Use the inputs that server accepts, such as `messages`.
The token is optional for a local server. Only use a trusted endpoint and use HTTPS outside localhost.

Binary and event-stream replies are `ReadableStream`s. Pass `{ returnRawResponse: true }` as the third argument
for the whole response. This binding grants no ordinary `fetch` access. `blade deploy` ships the declaration alone.
For a Worker implementing workerd's AI fetcher protocol, add `"service": "name"` inside `ai`. That Worker handles
`run`, `models` and `toMarkdown` locally without the endpoint or token.

## Packages

If the app has [esbuild](https://esbuild.github.io), BLADE bundles it on every local start and on `blade deploy`, so packages work as
they do with Wrangler:

```sh
npm install hono
npm install -D esbuild
```

Hono, Zod, Drizzle ORM, itty-router, GraphQL, jsonwebtoken, Marked and xml2js run as they come and are part of the
tests. A package that needs `node:` modules wants `"compatibility_flags": ["nodejs_compat"]` or a recent date. `BLADE_ESBUILD` names an
esbuild that is somewhere else. It runs in a jail of its own: it can only read the project, which is the directory with
the lock file, and has no network.

esbuild is not required. Any bundler will do that makes one ES module, for example
[rolldown](https://rolldown.rs) with `transform: { target: "es2024" }` and `cloudflare:*` as external. Point `main` at
what it makes and set `"no_bundle": true`. An app that was not bundled can only import its own files.

## Module rules and Worker Loaders

Use `rules` to choose how imports load. For example, a Worker can import SQL as a UTF-8 string and a binary file as an
`ArrayBuffer`. Both are default exports. The same rules apply to `blade serve` and `blade deploy`.

```json
{
  "main": "worker.js",
  "no_bundle": true,
  "rules": [
    { "type": "Text", "globs": ["**/*.sql", "**/*.html"], "fallthrough": true },
    { "type": "Text", "globs": ["*.txt"] },
    { "type": "Data", "globs": ["**/*.bin"] },
    { "type": "CommonJS", "globs": ["lib/*.cjs"] },
    { "type": "ESModule", "globs": ["src/*.js"] },
    { "type": "CompiledWasm", "globs": ["**/*.wasm"] }
  ],
  "worker_loaders": [{ "binding": "LOADER" }]
}
```

Paths start at the app directory. `*` matches within a path component and `**/` matches zero or more directories.
The first match wins. A rule disables later rules of the same type, including defaults, unless it sets `fallthrough` to
`true`. Without esbuild, BLADE follows literal imports and `require()` calls from `main`.

A Worker Loader runs code in a separate VM. Use a new ID when the code or its bindings change.

```js
const child = env.LOADER.get("greeting-v1", async () => ({
  compatibilityDate: "2026-12-14",
  mainModule: "child.js",
  modules: { "child.js": "export default { fetch(req, env) { return new Response(env.MSG) } }" },
  env: { MSG: "hello" },
  globalOutbound: null
}));
return child.getEntrypoint().fetch(request);
```

The child receives only the values and bindings you pass in `env`. With `globalOutbound: null` it cannot open a socket
or make an outbound HTTP request. Pass a service binding as `globalOutbound` to send its global `fetch` calls there.
Each cell caches up to eight loaded Workers. It evicts idle Workers first, so the callback can run again.

## More than one machine

Give the app to a bucket on an S3 server that supports conditional writes (tested with RustFS and Cloudflare R2).
Then start BLADE on each machine with that bucket and its own address.

```sh
export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...
blade deploy app --bucket s3://my-app --endpoint https://ACCOUNT.r2.cloudflarestorage.com
blade serve --host 0.0.0.0 --bucket s3://my-app --endpoint https://ACCOUNT.r2.cloudflarestorage.com \
  --advertise 10.0.0.1:8788
```

Run `blade deploy` again to change the app everywhere. Give it each `--service DIR` too. It takes the same
`--region` and bucket prefix as `serve`. The app and up to 32 services together may have 1024 files and take 16 MiB.
Only the configs, the static assets and the files the Workers import go to the bucket, never `.env`, `.dev.vars` or `.git`, and
`deploy` lists them as it uploads. Anyone who can write there can change the program.

With `blade serve app --bucket ...` the local app runs until the bucket has one. Each node changes one cell at a time.
Old and new code can call each other meanwhile. Keep their calls and what they write compatible. WebSockets of a cell
that ends close with 1012. A cell has ten seconds to finish its work. If the new app cannot start, the node
goes back to the last one. Deploy that one again before starting more nodes.

Any node answers any request. It works as [Cello](https://github.com/ryuzcorp/cello) does with a bucket:

- **One owner:** every object runs on one node, and the others pass its requests on. Nodes find each other through the
  bucket. A node with more objects than another gives it some, one at a time.
- **Nothing is said before it is safe:** an object's changes go to the bucket as [LTX](https://github.com/superfly/ltx)
  files. An answer, a call or a WebSocket message that depends on a write leaves once the bucket has it. A write
  therefore takes as long as two requests to the bucket, or less with `--confirm peers`. A read need not wait for that.
- **A node that dies** loses nothing it confirmed. The others take over its objects as they are needed, after about ten
  seconds, or at once after a clean stop. Alarms that were due run then.
- **A database of more than 32 MB** comes back page by page. The new owner gets the pages the object asks for first, and
  the rest in the background. Until then a query that reads much of it can exceed the time limit of its turn. A smaller
  one is fetched whole before the first request.
- **A node that cannot reach the bucket** for 5 to 8 seconds stops, so run it under something that starts it again.

Nodes prove to each other that they know a secret from the bucket, and encrypt what they send with keys of that one
connection (X25519, AES-256-GCM). Nobody has audited Blood's cryptography, so use a private network for `--advertise`
as well. All nodes of a fleet run the same version of BLADE.

With `--confirm peers` on every node, a write counts as soon as enough nodes have it on disk: all of two or three, or a
majority of more. That is faster than the bucket, which still gets it a moment later. Then keep each `--data` directory
across restarts: if so many nodes crash and lose their disks that nobody can tell what was confirmed last, the object
stays closed. Older versions of BLADE cannot use such a bucket any more.

## How it works

- **`blade serve`** starts and ends the others and holds the TLS signing key when configured. Each gets a `bwrap` jail of its own: no capabilities, no files but
  those named here, no network unless it needs one, and a short list of system calls, any other of which ends it.
  With Ctrl-C or `SIGTERM` the objects in memory are saved first, for up to 12 seconds. When it is killed, all end at once.
- **Front process:** serves HTTP and WebSockets, routes, and has any other process replaced that is silent for 4.5 seconds by default.
  Runs no program code. It has no files, and can open no connection but to other nodes.
- **Cell processes:** no network, 2 GB of address space, and only the app and the data of its own objects. A cell holds
  one VM per Worker and one per object, and owns its share of the objects. A full object still reads and deletes.
- **Egress process:** the outbound connections, only if a host is allowed. It can't see the app or its data.
- **Fleet process:** only with a bucket. It has the credentials and copies the app from the bucket. It runs no program code.
- **Storage:** one SQLite file per object. What an event writes until its next `await` is one transaction, committed
  before any answer or call leaves. An event stopped by a limit leaves nothing it had not committed.
- **Events interleave** at every `await`, as on Cloudflare. `blockConcurrencyWhile` holds the others back.
- **Clocks** stand still until the next `await` of I/O, as on Cloudflare.
- **Hibernation:** after 10 idle seconds an object's whole VM, memory included, is saved in its SQLite file and dropped.
  The next event resumes it without running the constructor. A crash can lose memory, but never pair old memory with
  newer storage. New code ignores old snapshots.
- **Caches, KV, D1, R2, queues and cron** are Durable Objects of a second program that the app can't touch.

[docs/architecture.md](docs/architecture.md) has the rest, down to the protocol between the processes.

By default a VM gets 1 second of processor time per turn and 64 MB of memory. An SQL statement that takes 90% of a turn and a regular
expression that searches too long fail with an error that the program can catch.

On a laptop with an NVMe disk: 0.1 ms for a call to an object that reads 20 rows, 1 ms for one that writes, which is how long
the disk takes, 4 ms to create an object, 2 ms to wake one, 60 MB/s into R2. A cell takes 27 MB, and 0.3 MB more per object in
memory. The slowest 1% next to Cloudflare's workerd, whose V8 runs JavaScript faster:

![BLADE and workerd compared: latency, memory and throughput](docs/bench.svg)

## Works

- **Inbound TLS 1.3** with HTTP/2 multiplexing and HTTP/1.1 over ALPN. WebSockets use HTTP/1.1 Upgrade over
  `wss://`. The Worker sees an `https://` request URL for both protocols.
- **Packages from npm**, with esbuild. TypeScript without it too.
- **WebAssembly:** `.wasm` files that the app or a package imports, also as `x.wasm?module`; all of WebAssembly 2.0,
  and relaxed SIMD; memory, tables and globals survive hibernation. `@resvg/resvg-wasm`, `yoga-wasm-web`, `sql.js` and
  `@silvia-odwyer/photon` run as they are. It is interpreted: loops that only compute take
  5 to 13 times as long as in workerd.
- **`Intl`**, with the languages, currencies, units and time zones that workerd has. The data is read out of workerd, and
  both are asked the same random questions: rare combinations of options differ.
- **`node:` modules**, with `nodejs_compat` or a compatibility date from 2026-08-04 on: `assert`, `buffer`, `crypto`
  (hashes, HMAC, PBKDF2, HKDF, random, secret keys, asymmetric keys, signatures and key agreement), `diagnostics_channel`, `events`,
  `net` and `tls` (clients), `os`, `path`, `process`, `querystring`, `stream`, `string_decoder`, `timers`, `url`, `util`,
  `zlib` (gzip, deflate, Brotli and Zstandard) and a few smaller ones,
  with workerd's answers. `AsyncLocalStorage` with `nodejs_als` too. `pg`, `postgres`, `mysql2`, `ioredis` and `redis`
  reach their servers.
- **Keys and signatures:** `node:crypto` generates RSA, RSA-PSS, EC (P-256, P-384 and P-521), Ed25519 and X25519
  key pairs. It reads and writes PEM, DER and JWK, signs and verifies messages in one call or with `createSign`
  and `createVerify`, and computes shared secrets with `diffieHellman`. The same curves work in `crypto.subtle`.
- **Compression:** `node:zlib` streams Zstandard with an 8 MiB decoding window limit and writes checksummed 32 KiB
  blocks. `level` sets the search effort for gzip and deflate (0 stores the bytes). Brotli uses `BROTLI_PARAM_QUALITY`.
- **`node:fs` and `node:fs/promises`** with the same Node compatibility setting. Read the linked JavaScript under
  `/bundle`, or write temporary files under `/tmp`. Each invocation gets its own directory. All temporary files in one
  VM share 16 MiB and 4,096 entries. There are also `/dev/null`, `/dev/zero`, `/dev/full` and `/dev/random`.
- **`node:http` and `node:https`** clients use `fetch` and its `--allow-fetch` list. To serve requests, import
  `httpServerHandler` from `cloudflare:node` and `export default httpServerHandler(http.createServer(listener))`.
  Request and response bodies stream in both directions.
- **Static assets:** `GET` and `HEAD`, also with a range or `If-None-Match`. All four ways of `html_handling`. For a path
  that has no file, `not_found_handling` can give it the nearest `404.html` or, for a single page app, `index.html`.
  `run_worker_first` for all requests or by path, with `*` and exceptions that begin with `!`.
  In the assets directory, `_redirects` can redirect or rewrite a path with status `200`, and `_headers` can set,
  append or remove headers. Both take `*` and `:name` captures. `.assetsignore` keeps matching files out of both
  static responses and the deployed assets. Restart or deploy again to pick up changes to the rules.
- **`HTMLRewriter`** transforms UTF-8 response bodies as they arrive. Element, text, comment, doctype, end-tag and
  document-end handlers can be async. Select by tag, id, class, attribute, child or descendant, with `:not()`,
  `:first-child`, `:first-of-type`, `:nth-child()`, `:nth-of-type()` and selector lists. A transform preserves the
  content type and drops the old content length. [Parser limits](docs/architecture.md#htmlrewriter) bound unfinished markup.
- **HTTP** supports streamed uploads to the network, services and Durable Objects. A buffer, a
  `FixedLengthStream` or a stream with `expectedLength` supplies the length. Other streams use chunked
  encoding even if the caller sets `Content-Length`. HTTP header values map each byte to the same code
  point in the range U+0000 to U+00FF. BLADE rejects line breaks and NUL in field values.
- **Workers:** `fetch`, `queue`, `scheduled` and `tail` handlers, as an object or a `WorkerEntrypoint`; service bindings, with
  `fetch` and RPC, to itself and to other Workers, also with `Symbol.dispose`. Service fetches follow up to 20 redirects,
  with `manual` to return the redirect or `error` to throw (requires `fetch_redirect_error`). `ctx.props` from the binding or from
  `ctx.exports.Name({ props })`; `waitUntil`, also after the answer;
  streamed bodies both ways, also into buffers of your own (`mode: "byob"`); `CompressionStream` and `DecompressionStream` (`gzip`, `deflate`, `deflate-raw`, `brotli`); WebSockets,
  incoming, in pairs, and outgoing with `new WebSocket(url, protocols?)` under the same allowlist as `fetch`; timers; `fetch` and `cloudflare:sockets`, each
  with an allowlist, gzip, deflate, Brotli and Zstandard in the answers to `fetch`, and `data:` URLs;
  `crypto.subtle` with `DigestStream`; `URL` and `URLPattern`;
  `TextDecoder` for UTF-8, UTF-16 and the encodings of one byte per character; `FormData` and `Blob`; `structuredClone`;
  `MessageChannel`; `reportError`; the whole `console`.
- **Caches:** `caches.default` and `caches.open(name)`, shared by the cells and Workers of the app. Streamed bodies,
  expiry, `Vary`, ranges and conditional requests. Also `HEAD`, `ignoreSearch` and `ignoreVary`. Each cache keeps up to
  1 GiB in 50,000 responses. After that, or when its storage is full, the oldest make room.
- **RPC** to objects and Workers, with everything a structured clone can carry, and also `ReadableStream`, `Request`,
  `Response`, stubs of objects and services, functions and instances of `RpcTarget`. Arguments and answers alike.
  `using session = await stub.open()` gives a handle back when it goes out of scope.
- **Binding sockets** connect a Worker to a Durable Object or service. `stub.connect("echo:1234")` returns a
  `Socket` and calls the bound object's or Worker's `connect(socket)` handler. The address identifies the
  connection to the handler. No external TCP connection is made. Binding sockets do not support TLS.
- **Durable Objects:** also those of another Worker (`script_name`).
  `sql.exec`, `kv` and async storage, `transaction` and `transactionSync`; alarms; hibernating WebSockets with tags,
  attachments and automatic answers. SQL cursors support early `close()` and `using`.
  `ctx.facets.get(name, () => ({ class: ctx.exports.Child }))` opens a child with its own SQL and KV storage.
  `abort(name, error)` resets it and keeps its data. `delete(name)` removes its data and descendants.
  `env.NS.jurisdiction("eu")` scopes object ids. BLADE preserves the jurisdiction on the id and does
  not enforce geographic placement or compliance requirements.
- **KV:** metadata, expiry, listing by prefix. **R2:** ranges, conditions, multipart uploads, MD5,
  SHA-1, SHA-256, SHA-384, SHA-512 and `ssecKey` (AES-256-GCM). **D1:** `batch`, `exec`, causal sessions with commit
  bookmarks, and `dump()` for databases up to 8 MiB including internal storage. A dump contains the user database
  without BLADE's bookkeeping tables.
- **SQL** supports `RIGHT`, `FULL` and `NATURAL JOIN`, and priority traversal with `ORDER BY` in a recursive CTE.
- **Workflows:** durable steps, retries with constant, linear or exponential backoff, timeouts, sleep and event waits.
  No subscriptions, rollback handlers or partial restarts.
- **Queues:** batches, delays, retries, dead letter queues. At least once. A bound service may consume a queue too.
- **Cron triggers:** on the app and its services. A run that was due while BLADE was down happens once, at the next start.

## Doesn't

- Host files, persistent files in `/tmp`, filesystem watchers and OS listening sockets. HTTP servers receive Worker
  requests only. `net.createServer` and `tls.createServer` throw. A package may import other unsupported `node:` modules
  and gets an error when it uses one. `node:zlib` has no custom dictionaries. Zstandard uses fixed settings.
  As in workerd, the web's `CompressionStream` and `DecompressionStream` reject `"zstd"`.
- TLS older than 1.3 for sockets.
- Classes that extend `Function`. A `FinalizationRegistry` never calls back. `eval` and
  `new Function` throw, as they do on Cloudflare, so template engines that make code from text need their precompiled form.
- In regular expressions, properties of strings (`\p{RGI_Emoji}`). `\p{…}` knows Unicode 16.
- In `Intl`: Persian, calendars other than the Gregorian and the Buddhist, and `v8BreakIterator`. `Segmenter` finds no
  words in Thai, Chinese and Japanese, only characters.
- WebAssembly: threads, exceptions, `promising` and `Suspending`. Compiling from
  bytes throws, as on Cloudflare.
- Of Workers AI: search, WebSockets and batch jobs. Of Worker Loaders: Durable Object classes, tails and limits per Worker.
- RSA key generation outside 2048 through 4096 bits in steps of 128, or with another exponent than 65537.
  `node:crypto` has no encrypted private keys, JWK for RSA-PSS or separate digest for MGF1.
- A `fetch` redirect cannot repeat a body after more than 8 MiB have gone out.
- Config for anything else, and most compatibility flags.
- `TextDecoder` for Chinese, Japanese and Korean encodings other than Unicode.

## Build

With Blood 0.0.22, clang and git. The binary of a release (`--static`) runs on any Linux and is optimized by what a first build
runs in `tests/training`; it needs clang, lld and llvm 23, and `musl-dev`:

```sh
./scripts/build.sh [--static]            # makes bin/blade
./scripts/check.sh                       # check and lint
./tests/e2e.sh                           # a minute and a half; also needs curl, jq and python3; `e2e.sh limits` runs tests/e2e/limits.sh
./tests/bench/run.py 5 result.json       # against workerd, a quarter of an hour; `chart.py` draws docs/bench.svg from it
./tests/chaos.py SEED SECONDS [peers]    # three nodes that fail at random; no confirmed write may get lost
npm --prefix tests/npm ci --ignore-scripts  # once, for the tests with packages
npm --prefix tests/workerd ci --ignore-scripts && node tests/workerd/run.mjs    # against workerd; about a minute
```

`tests/workerd/` runs the same programs on BLADE and on Cloudflare's workerd. The cases in `passing.txt` must give the
same answers, and after a fix `run.mjs --update` adds those that now do. `node tests/node/check.mjs` does it for the
`node:` modules, with Node 24 as the third. It also exchanges Zstandard frames and signatures with Node.
`tests/sql/run.py PORT SEED SEEDS` compares random queries
with SQLite, and `tests/wpt/run.sh` runs the official tests of the web platform: what still fails is in its
`failing.txt`, which may only get shorter. The language, WebAssembly and `Intl` are tested in Bless.

What a program sees of the language, the web and Node is mostly Bless's: change it there, then set `bless_commit` in
`scripts/deps.sh`. `BLESS=../bless ./scripts/build.sh` takes that commit from a checkout before it is pushed.

`js/` is what BLADE adds to that runtime: TypeScript that Bless strips the types from when a cell starts. `npm ci && npm run check` checks them. `js/conform.ts` lists what does not have Cloudflare's types yet.

To release, set `VERSION` in `pkg/blade/main.blood`, land it on `main` and push the tag `vVERSION`. CI builds, tests and
publishes.

## Contributors

[@AmeinEskinder](https://github.com/AmeinEskinder) encrypted the links between nodes, wrote `CompressionStream` and the decoding
of `fetch` answers, keeps Blood up to date, and found that an app could read the data of every object when the data
directory was inside the app. Service bindings are his too.

## License

[Apache-2.0](LICENSE). The build fetches Bless, which has parts of PsychoScript and follows Node, web-streams-polyfill and urlpattern-polyfill
(all MIT), and Blood packages under their own licenses. It changes Bless, `http` and `bsqlite` with [these patches](patches).
