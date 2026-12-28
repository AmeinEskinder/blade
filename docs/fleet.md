---
title: More than one machine
description: Several nodes that share a bucket, and deployments to all of them.
group: Use
order: 9
---

Give the app to a bucket on an S3 server that supports conditional writes (tested with RustFS and Cloudflare R2).
Then start BLADE on each machine with that bucket and its own address.

```sh
export AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=...
blade deploy app --bucket s3://my-app --endpoint https://ACCOUNT.r2.cloudflarestorage.com
blade serve --host 0.0.0.0 --bucket s3://my-app --endpoint https://ACCOUNT.r2.cloudflarestorage.com \
  --advertise 10.0.0.1:8788
```

## Encrypted bindings

Give every node the same private `BLADE_SECRET_KEY` or [key file](cli.md).
Use the same bucket prefix, region and secret environment for each node. For example,

```sh
blade secret put TOKEN --env prod --secret-key-file /etc/blade/secret.key \
  --bucket s3://my-app --endpoint https://ACCOUNT.r2.cloudflarestorage.com < token.txt
blade serve --env prod --secret-key-file /etc/blade/secret.key \
  --bucket s3://my-app --endpoint https://ACCOUNT.r2.cloudflarestorage.com \
  --advertise 10.0.0.1:8788 --admin 127.0.0.1:9090
```

The default set lives in `secrets.json`, and named sets in `secrets/NAME.json`.
The bucket exposes names and update times. Each value and its data key are encrypted.
Conditional writes reject concurrent changes. Retry the command after reviewing the new set.
On bucket-only nodes `--env` selects bindings independently of the configuration already
selected at deploy time. Restart nodes to pick up changes. A wrong key or a changed
ciphertext prevents startup. Restrict write access to the bucket because a writer can
replace the Worker with code that reads its bindings.

## Deployments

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
