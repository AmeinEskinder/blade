---
title: Command line
description: Every option of blade serve, HTTPS, and which hosts an app may reach.
group: Use
order: 3
---

```sh
blade serve [APP] [options]
blade deploy [APP] [options]
blade secret put NAME [options]
blade secret list [options]
blade secret delete NAME [options]
```

`blade deploy` puts an app into a bucket, for [more than one machine](fleet.md).

| Option | Default | |
|---|---|---|
| `--env NAME` | top level | Select the local app configuration and secret set. With a bucket-only app this selects just the secret set |
| `--secret-key-file FILE` | `BLADE_SECRET_KEY` | Read the wrapping key from this file on `serve` or `secret` |
| `--admin ADDR:PORT` | off | Separate plain HTTP listener for health checks and Prometheus |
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


## Secrets

Generate a random 32-byte key once, store it separately and back it up securely.
Use 64 hex digits or standard base64. A key file must be a regular file outside the
data directory, app and service projects, including their bundler workspaces, with no other hard links.

```sh
umask 077
openssl rand -base64 32 > /etc/blade/secret.key
blade secret put TOKEN --data /var/lib/blade --secret-key-file /etc/blade/secret.key < token.txt
blade secret list --data /var/lib/blade --secret-key-file /etc/blade/secret.key
blade serve app --data /var/lib/blade --secret-key-file /etc/blade/secret.key
```

`put` reads UTF-8 from standard input until EOF and removes one final line ending. It replaces
an existing value. `list` prints names and update times in Unix milliseconds. `delete NAME`
removes one binding. The commands use `.blade` in the current directory by default.
Pass the same `--data` as the server, or use the [fleet options](fleet.md). Pass `--env NAME`
on every command for a named set. Names allow letters, digits, dots, underscores and hyphens
up to 128 ASCII bytes. The JSON-encoded bindings together may take up to 64 KiB.
Restart the server after changes. See [local development](configuration.md) for dotenv files.

## Health and metrics

With `--admin 127.0.0.1:9090`, scrape `http://127.0.0.1:9090/metrics` with Prometheus.
Keep this listener on a trusted network. It has no authentication or TLS, even when the public
listener uses HTTPS. Only GET is supported. Requests on the public port still go to the app.

- `/healthz` returns 200 and `ok` while all required child processes are alive, otherwise 503.
- `/readyz` returns 200 and `ready` after the app and all processes are ready. It returns 503
  during startup, replacement and rolling deployment. A fleet node needs its lease and an active app.
- `/metrics` returns Prometheus text format 0.0.4. Request counts by kind and status and a duration
  histogram cover routed requests through response headers. Cell, object and WebSocket gauges show
  current load. Counters track restarts, hibernations, turn outcomes and CPU seconds. Fleet nodes
  also expose successful LTX uploads and the number of pending commits.

## HTTPS

Without the TLS options, the listener serves plain HTTP/1.1. To serve HTTPS on the same port instead, run

```sh
blade serve examples/counter --tls-cert /etc/blade/fullchain.pem --tls-key /etc/blade/key.pem
```

Keep the key outside the app and service projects (including their esbuild workspaces) and the data directory.
Use a file with no other hard links. Each PEM file may be up to 64 KiB.
After replacing both files, send `SIGHUP` to `blade serve`. New connections use the new certificate.
An invalid pair leaves the old one in use. Existing connections stay open in either case.
Blood's native TLS implementation is unaudited and its authors advise against production use.


## Outbound connections

An app reaches nothing unless you name it with `--allow-fetch` or `--allow-connect`.

Outbound connections try both IPv4 and IPv6. Quote bracketed addresses in the shell, for example
`--allow-fetch '[::1]'` or `--allow-connect '[2001:db8::1]:443'`. To allow a single HTTP or WebSocket port on an
IPv6 host, use `--allow-fetch '[::1]:8080'`. Only an explicit address or `localhost` can allow a private destination.
Wildcards check each DNS answer and each redirect, including the IPv4 address inside an IPv4-mapped IPv6 address.
