# blade

Durable Objects for code you don't trust, written in [Blood](https://blood-lang.org). Programs run in
[PsychoScript](https://github.com/anomalyco/psychoscript), a JavaScript interpreter with no access to anything it isn't
handed. There is no V8, JavaScriptCore or Bun.

**Proof of concept.** Blood calls itself early pre-alpha and PsychoScript's Blood port is young. Don't put it on the
internet.

## Run

Linux x86-64 with Blood 0.0.19, clang, git, `bwrap` (bubblewrap) and `prlimit` (util-linux).

```sh
./scripts/build.sh
./bin/blade serve examples/counter       # http://127.0.0.1:8787, data in examples/counter/.blade
curl localhost:8787/increment
./tests/e2e.sh                          # about 25 seconds
```

An app is a directory with a `wrangler.json` (`main`, `vars` and `durable_objects.bindings` are read; plain JSON, no
comments) and JavaScript or TypeScript modules.

## How it works

- **Front process:** serves HTTP, and kills the cell process when an answer takes over 3 seconds. Runs no program code.
- **Cell process:** one per app, in a `bwrap` jail with no network, no capabilities, 2 GB of address space, and no files
  but the app, its data and `/usr`. It holds one VM for the worker and one per object.
- **Storage:** one SQLite file per object. An event's writes are one transaction, committed before its answer or a call
  to another object leaves. An event stopped by a limit leaves nothing it had not committed.
- **Hibernation:** after 10 idle seconds an object's whole VM, memory included, is saved in its SQLite file and dropped.
  The next event resumes it without running the constructor. The first write afterwards deletes the snapshot in the same
  transaction, so a crash can lose memory but never pair old memory with newer storage. New code ignores old snapshots.
- **Alarms:** at least once, with six retries. The retry is on disk before the handler runs.

Per event: 1 second and 64 MB in the VM.

## Works

`fetch`; Durable Object classes, `idFromName`, `getByName`, `newUniqueId`, stubs with `fetch` and method calls;
`storage.sql.exec`, `storage.kv`, async `get`/`put`/`delete`/`list`/`deleteAll`, `transactionSync`, alarms;
`blockConcurrencyWhile`; `waitUntil`.

## Doesn't

- Outbound `fetch`, WebSockets, streaming bodies, timers, KV, D1, R2, queues, cron triggers.
- `#private` fields, `Proxy`, `Reflect`, `Symbol()`, most npm packages: PsychoScript has none of them.
- Values that aren't JSON in `storage.put` and method calls: a `Date` arrives as a string.
- Two events at once. An app handles one request at a time, and an object waiting for another refuses new calls, so a
  cycle of calls fails instead of deadlocking.
- `waitUntil` work after the answer: the answer waits for it.
- More than one machine.

## License

[Apache-2.0](LICENSE). The build fetches PsychoScript (MIT) and Blood packages under their own licenses.
