---
title: Packages
description: npm packages, bundled with esbuild.
group: Use
order: 5
---

If the app has [esbuild](https://esbuild.github.io), BLADE bundles it on every local start and on `blade deploy`, so packages work as
they do with Wrangler:

```sh
nub add hono
nub add -D esbuild
```

npm, pnpm, Yarn and Bun work too.

Hono, Zod, Drizzle ORM, itty-router, GraphQL, jsonwebtoken, Marked and xml2js run as they come and are part of the
tests. A package that needs `node:` modules wants `"compatibility_flags": ["nodejs_compat"]` or a recent date. `BLADE_ESBUILD` names an
esbuild that is somewhere else. It runs in a jail of its own: it can only read the project, which is the directory with
the lock file, and the packages that its links lead to in a store of Nub or pnpm. It has no network.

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

Set `limits: { cpuMs: 50, subrequests: 4 }` in the loaded code to restrict the child. `subRequests`
is also accepted. The cell takes the smaller of those values and the parent's effective limits.
A zero subrequest budget prevents all calls. Supply service bindings as `tails: [env.OBSERVER]` for
a trace of each child invocation. Each consumer must be reachable by the parent.

Inside a Durable Object, use a class exported by the loaded module as a facet.

```js
const plugin = this.ctx.facets.get("plugin", () => ({
  class: child.getDurableObjectClass("Plugin", { props: { tag: "local" } }),
}));
return plugin.run();
```

The instance lives in the loaded VM. It sees the child's environment and the facet's SQL and KV storage.
Storage survives eviction. Use a named loader id so the cell can reload the module. Loaded classes do
not register a global namespace or schedule alarms.
