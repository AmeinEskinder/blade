---
title: Configuration
description: What wrangler.json may say, environments, constants and limits.
group: Use
order: 4
---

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

## Environments, constants and limits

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
Keep secrets out of them. Use [`blade secret`](cli.md) for encrypted bindings.

### Local secrets

For `blade serve app` without a bucket, put development values in `app/.dev.vars`.
Keep these files out of version control. The format is dotenv, for example

```dotenv
API_TOKEN="test#token"
export LABEL='local test'
MESSAGE="first line\nsecond line"
```

Unquoted values stop at a comment. Quoted values can span lines. Double quotes expand
`\n` and `\r`. The last definition wins. With `--env prod`, BLADE reads only
`.dev.vars.prod` if present and otherwise falls back to `.dev.vars`.
Development values override encrypted local bindings, which override `vars`. The main
Worker and its Durable Objects receive strings on `env`. Services do not inherit them.
Files beginning with `.dev.vars` are excluded from static assets, bundles and deployments.
A bucket-backed server ignores local dotenv files.

Each `define` value is a string containing JSON or an identifier such as `globalThis.VERSION`. Both esbuild and
the built-in module loader substitute identifiers and dotted references in code. The example makes `DEBUG` a boolean
and `process.env.MODE` a string.

A Worker and its objects get 1000 ms per turn and 10000 subrequests per invocation by default. The config takes the
values that Cloudflare takes. Each is capped by the corresponding
`serve` option on each node. A larger ceiling alone leaves the default unchanged. Fetches and binding calls
share the invocation's counter across awaits.
