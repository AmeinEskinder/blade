---
title: How it works
description: The processes, storage, hibernation and limits.
group: Inside
order: 10
---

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

[Architecture](architecture.md) has the rest, down to the protocol between the processes.

By default a VM gets 1 second of processor time per turn and 64 MB of memory. An SQL statement that takes 90% of a turn and a regular
expression that searches too long fail with an error that the program can catch.
