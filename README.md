<p align="center"><img src="docs/cover.jpg" alt="BLADE, Blood Lang Actor Durable Execution: a red sword with wings at its hilt, between gothic arches"></p>
<h1 align="center">BLADE</h1>
<p align="center"><b>B</b>lood <b>L</b>ang <b>A</b>ctor <b>D</b>urable <b>E</b>xecution</p>

A runtime for Durable Objects, written in [Blood](https://blood-lang.org). Programs run in
[Bless](https://github.com/ryuzcorp/bless), a JavaScript interpreter in Blood too. There is no V8, JavaScriptCore or Bun.

**Proof of concept.** Blood calls itself early pre-alpha and Bless is young. Programs are jailed and
limited, but nobody has audited any of it: run only code you trust, and don't put it on the internet.

**[Documentation](https://blade.bloodpkgs.org)**: [quick start](docs/quickstart.md), [command line](docs/cli.md),
[configuration](docs/configuration.md), [what works](docs/compatibility.md), [how it works](docs/how-it-works.md)

- **Objects keep their memory.** After 10 idle seconds an object is saved to its SQLite file, variables included, and the
  next request goes on from there.
- **Writes are on the disk before you get the answer.** Writes that come together share the wait.
- **Every process has a jail of its own**, and an app reaches only the hosts that you name.
- **One machine or several**, which then [share an S3 bucket](docs/fleet.md).

Work that keeps the processor busy takes several times as long as on Cloudflare, and work with data and connections does not.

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
after it came out, unless you name it: `'github:ryuzcorp/blade[prerelease=true]@0.1.0-beta.5'`.

If `bwrap` has "no permissions", the system forbids user namespaces, as Ubuntu 24.04 and containers do. On Ubuntu:
`sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0`. That permits them for every program.

## Run

```sh
blade serve examples/counter             # http://127.0.0.1:8787
curl localhost:8787/increment
```

An app is a directory with a Worker in JavaScript or TypeScript and a `wrangler.json`. Durable Objects with SQLite, KV, D1, R2,
queues, cron, Workflows, assets and packages from npm work. [Several machines](docs/fleet.md) can share an S3 bucket.

## Performance

On a laptop with an NVMe disk: 0.1 ms for a call to an object that reads 20 rows, 1 ms for one that writes, which is how long
the disk takes, 4 ms to create an object, 0.5 ms to wake one, 60 MB/s into R2. A cell takes 26 MB, and 0.3 MB more per object in
memory. The slowest 1% next to Cloudflare's workerd, whose V8 runs JavaScript faster:

![BLADE and workerd compared: latency, memory and throughput](docs/bench.svg)

## Working on it

With Blood 0.0.25, clang and git: `./scripts/build.sh` makes `bin/blade`, and `./tests/e2e.sh` tests it.
[Contributing](docs/contributing.md) has the rest, and [Architecture](docs/architecture.md) how it is
made. The documentation is in `docs`.

## Contributors

[@AmeinEskinder](https://github.com/AmeinEskinder) encrypted the links between nodes, wrote `CompressionStream` and the decoding
of `fetch` answers, keeps Blood up to date, and found that an app could read the data of every object when the data
directory was inside the app. Service bindings are his too.

## License

[Apache-2.0](LICENSE). The build fetches Bless, which has parts of PsychoScript and follows Node, web-streams-polyfill and urlpattern-polyfill
(all MIT), and Blood packages under their own licenses. It changes Bless, `http` and `bsqlite` with [these patches](patches).
See the [third-party notices](THIRD_PARTY_NOTICES) for the Temporal polyfill and the rapidhash algorithm used in Wasm stack traces.
