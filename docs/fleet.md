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

## Secret bindings

Give every node the same [`--secrets` file](cli.md). For example,

```sh
blade serve --secrets /etc/blade/secrets.env \
  --bucket s3://my-app --endpoint https://ACCOUNT.r2.cloudflarestorage.com \
  --advertise 10.0.0.1:8788 --admin 127.0.0.1:9090
```

Restart nodes to pick up changes. Restrict write access to the bucket because a writer can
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

A deploy that adds [migration steps](configuration.md#durable-object-migrations) pauses the fleet.
Upgrade every node first. Each node stops serving, finishes its uploads and rejoins once the new app
is in place. The bucket must support copying objects and conditional deletes. Allow time for every
object of a class to be copied. Back up the bucket before a deletion.

Keep `migrations.json` with the data. A rename stops if the destination has data. If a deploy stops
during a move, repeat it with the same files after 30 seconds. Nodes wait while the move is unfinished.
With `--confirm peers`, bring missing disks back if too few have finished uploading their votes.
If the app is local on each node, give them all the same migration history before restarting them.

The bucket keeps the current and previous apps, every app a live node runs, and all bundles less than a day old.
One node checks for older bundles each hour. It also removes old `drained/` records once the node's lease
is gone and no object still counts its vote.

Any node answers any request. It works as [Cello](https://github.com/ryuzcorp/cello) does with a bucket:

- **One owner:** every object runs on one node, and the others pass its requests on. Nodes find each other through the
  bucket. A node with more objects than another gives it some, one at a time. Even with the same number
  of objects, a busy node can give a quieter one some of its traffic. Objects with open WebSockets stay put.
- **Nothing is said before it is safe:** an object's changes go to the bucket as [LTX](https://github.com/superfly/ltx)
  files. An answer, a call or a WebSocket message that depends on a write leaves once the bucket has it. A write
  therefore takes as long as two requests to the bucket, or less with `--confirm peers`. A read need not wait for that.
- **A node that dies** loses nothing it confirmed. The others take over its objects as they are needed, after about 12
  seconds, or at once after a clean stop. Alarms that were due run then.
- **A database of more than 32 MB** comes back page by page. The new owner gets the pages the object asks for first, and
  the rest in the background. Until then a query that reads much of it can exceed the time limit of its turn. A smaller
  one is fetched whole before the first request.
- **A node that cannot renew its lease** stops serving when either clock reaches 10.5 seconds from the start of
  its last successful renewal. A node normally renews every two seconds. It retries temporary bucket errors.
  Run it under a supervisor that restarts it if the outage lasts longer.

## Stop a node

Send `SIGTERM` or `SIGINT` to `blade serve`. Allow 12 seconds before forcing it to exit. The node stops
taking requests. It sends HTTP/2 clients `GOAWAY` and gives streams it already accepted up to nine seconds to finish.
It saves awake objects as their turns finish and uploads the snapshots before releasing its lease.
The next node running the same build and app resumes the saved VMs without running their constructors.
A second signal, a crash, or a busy object that cannot hibernate in time can cost unsaved memory.
Keep important state in storage.

## Protect node connections

Nodes prove to each other that they know a secret from the bucket, and encrypt what they send with keys of that one
connection (X25519, AES-256-GCM). Nobody has audited Blood's cryptography, so use a private network for `--advertise`
as well. All nodes of a fleet run the same version of BLADE.

With `--confirm peers` on every node, a write counts as soon as enough nodes have it on disk: all of two or three, or a
majority of more. That is faster than the bucket, which still gets it a moment later. Then keep each `--data` directory
across restarts: if so many nodes crash and lose their disks that nobody can tell what was confirmed last, the object
stays closed. Older versions of BLADE cannot use such a bucket any more.

## Rotate the shared secret

Upgrade all nodes first so they can reload `fleet.json` and use the same `journal-id` across rotations.
Leave `journal-id` in the bucket, including when a node is offline.

1. Read `fleet.json` under the bucket prefix and keep its ETag. Preserve `format`.
2. Copy `secret` into `previous_secret`. Set `secret` to 32 new random bytes encoded as 64 lowercase hex
   digits. Replace the object with an `If-Match` on the ETag. If the condition fails, read it again before editing.
3. Wait for every running node to log `fleet keys updated`. Nodes check every 1.5 seconds. A failed read or
   malformed record leaves the last valid keys in use. Nodes that missed the update can still use the old key.
4. Read the record again. Remove `previous_secret` with another conditional write once all nodes have the new key.
   Wait for each node to log the update before the next rotation.

Existing links keep their session keys. To end sessions that might have used a compromised secret, restart each
node in turn after retiring that secret.
