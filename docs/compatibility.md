---
title: Compatibility
description: What of the Workers platform works, and what does not.
group: Start
order: 2
---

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
  content type and drops the old content length. [Parser limits](architecture.md#htmlrewriter) bound unfinished markup.
- **HTTP** supports streamed uploads to the network, services and Durable Objects. A buffer, a
  `FixedLengthStream` or a stream with `expectedLength` supplies the length. Other streams use chunked
  encoding even if the caller sets `Content-Length`. Forwarding a request or copying its headers preserves
  the original header bytes. By default, header values use the Web IDL `ByteString` mapping from each octet to
  U+0000 through U+00FF. Use `blade serve APP_DIR --header-encoding utf8` for workerd's Unicode header API.
  JavaScript then writes UTF-8 and reads invalid sequences as U+FFFD. Both modes reject line breaks and NUL
  in field values. Header encoding is independent of the storage mode.
- **Workers:** `fetch`, `queue`, `scheduled` and `tail` handlers, as an object or a `WorkerEntrypoint`; service bindings, with
  `fetch` and RPC, to itself and to other Workers, also with `Symbol.dispose`. Service fetches follow up to 20 redirects,
  with `manual` to return the redirect or `error` to throw (requires `fetch_redirect_error`). `ctx.props` from the binding or from
  `ctx.exports.Name({ props })`; `waitUntil`, also after the answer;
  streamed bodies both ways, also into buffers of your own (`mode: "byob"`); `CompressionStream` and `DecompressionStream` (`gzip`, `deflate`, `deflate-raw`, `brotli`); WebSockets,
  incoming, in pairs, and outgoing with `new WebSocket(url, protocols?)` under the same allowlist as `fetch`; timers; `fetch` and `cloudflare:sockets`, each
  with an allowlist, gzip, deflate, Brotli and Zstandard in the answers to `fetch`, and `data:` URLs;
  `crypto.subtle`, `URL` and `URLPattern`;
  `TextDecoder` for UTF-8, UTF-16 and the encodings of one byte per character; `FormData` and `Blob`; `structuredClone`;
  `MessageChannel`; `reportError`; the whole `console`.
- A script with no default export can use `addEventListener("fetch", handler)`. Call
  `event.respondWith(responseOrPromise)` during dispatch. The event also supports `waitUntil()` and
  `passThroughOnException()`. Outbound requests still require `--allow-fetch`.
- Import `env` and `withEnv` from `cloudflare:workers`. `withEnv(bindings, fn)` replaces the bindings visible
  through the imported `env` inside `fn` and its async continuations. Concurrent calls have separate scopes.
- `new crypto.DigestStream(algorithm)` accepts SHA-1, SHA-256, SHA-384, SHA-512 and MD5. Close the writable
  stream before awaiting its `digest` promise for the result as an `ArrayBuffer`.
- **Caches:** `caches.default` and `caches.open(name)`, shared by the cells and Workers of the app. Streamed bodies,
  expiry, `Vary`, ranges and conditional requests. Also `HEAD`, `ignoreMethod`, `ignoreSearch` and `ignoreVary`. Each cache keeps up to
  1 GiB in 50,000 responses. After that, or when its storage is full, the oldest make room.
- **RPC** to objects and Workers, with everything a structured clone can carry, and also `ReadableStream`, `Request`,
  `Response`, stubs of objects and services, functions and instances of `RpcTarget`. Arguments and answers alike.
  `using session = await stub.open()` gives a handle back when it goes out of scope. Use `dup()` for an
  independent share. Calls and property reads can be chained before awaiting, for example
  `await stub.open().profile.email()`. A chain built before the send takes one subrequest.
  On classes, RPC exposes prototype methods and getters. On plain objects and arrays it reads own keys.
  Names starting with `_` and members of `Object.prototype` are unavailable over RPC.
  BLADE also supports indexed array paths and passing pending RPC calls or properties as arguments.
  A same-target argument is evaluated on the receiver. Other destinations receive its resolved value.
  The pinned workerd rejects pending arguments with `DataCloneError` and does not resolve array indices.
  BLADE also lets you dispose of a pending property read and duplicate a promise before awaiting it.
- **Binding sockets** connect a Worker to a Durable Object or service. `stub.connect("echo:1234")` returns a
  `Socket` and calls the bound object's or Worker's `connect(socket)` handler. The address identifies the
  connection to the handler. No external TCP connection is made. Binding sockets do not support TLS.
- **Durable Objects:** also those of another Worker (`script_name`).
  `sql.exec`, `kv` and async storage, `transaction` and `transactionSync`; alarms; hibernating WebSockets with tags,
  attachments and automatic answers. SQL cursors support early `close()` and `using`.
  `ctx.facets.get(name, () => ({ class: ctx.exports.Child }))` opens a child with its own SQL and KV storage.
  `abort(name, error)` resets it and keeps its data. `delete(name)` removes its data and descendants.
  `clone(source, target)` copies a subtree. Exported facet classes can set independent storage alarms.
  `env.NS.jurisdiction("eu")` scopes object ids. BLADE preserves the jurisdiction on the id and does
  not enforce geographic placement or compliance requirements.
- **KV:** metadata, expiry, listing by prefix. **R2:** ranges, conditions, multipart uploads, MD5,
  SHA-1, SHA-256, SHA-384, SHA-512 and `ssecKey` (AES-256-GCM). **D1:** `batch`, `exec`, causal sessions with commit
  bookmarks, and `dump()` for databases up to 8 MiB including internal storage. A dump contains the user database
  without BLADE's bookkeeping tables.
- **SQL** supports `RIGHT`, `FULL` and `NATURAL JOIN`, and priority traversal with `ORDER BY` in a recursive CTE.
- **Workflows:** durable steps, retries with constant, linear or exponential backoff, timeouts, sleep and event waits.
  Steps can register rollback handlers. Instances support partial restarts and status subscriptions.
- **Worker Loaders:** each child has its own CPU and subrequest ceilings. A parent can delegate tail consumers
  and use `getDurableObjectClass` to start a class as a facet in the child's VM.
- **Queues:** batches, delays, retries, dead letter queues. At least once. A bound service may consume a queue too.
- **Cron triggers:** on the app and its services. A run that was due while BLADE was down happens once, at the next start.

## Compatibility dates

`global_navigator` enables `Navigator` and `navigator` from 2022-03-21. The user agent is
`Cloudflare-Workers`. `enable_navigator_language` adds `language` and `languages` from 2025-05-19.
Use `no_global_navigator` or `disable_navigator_language` to opt out.

From 2026-12-01, `temporal` enables the Temporal polyfill and `wasm_source_url_support` gives imported
WebAssembly modules source names in stack traces. The new module registry uses a `file:///bundle/` URL.
The legacy registry uses the module path. Without source URL support, traps use a `wasm://wasm/` identifier.

## Testing with local workerd storage behavior

`blade serve APP_DIR --storage workerd-local` reproduces the experimental local services used by the
workerd comparison suite. **R2 stores plaintext in this mode, even with an SSE-C key. Use test data only.**
The mode uses a separate `workerd-local` subdirectory of the data directory and cannot use a replication bucket.
The default `--storage blade` retains the encryption, D1 exports and cache variants described above.

- R2 checks SSE-C key format on reads, writes and multipart uploads. Any valid key or no key can read the object.
- D1 treats bookmarks as opaque strings. `dump()` rejects with `D1_DUMP_ERROR: Status + 404`.
- The cache keeps the last response for each URL and rejects `Vary: *`. Use `ignoreMethod` for non-GET
  requests, including HEAD. Specifying `ignoreSearch` or `ignoreVary` raises an error, even when set to false.

## What does not work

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
- Of Workers AI: search, WebSockets and batch jobs. Of Worker Loaders: streaming tails and per-entrypoint limits.
- RSA key generation outside 2048 through 4096 bits in steps of 128, or with another exponent than 65537.
  `node:crypto` has no encrypted private keys, JWK for RSA-PSS or separate digest for MGF1.
- A `fetch` redirect cannot repeat a body after more than 8 MiB have gone out.
- Config for anything else, and most compatibility flags.
- `TextDecoder` for Chinese, Japanese and Korean encodings other than Unicode.
