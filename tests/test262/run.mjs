// Runs test262, the official test suite of the language, in BLADE's interpreter, and compares what fails with
// failing.txt. That list may only get shorter: a new failure and a stale line both fail the run.
//
// Usage: node run.mjs [--update] [--verbose] [path-prefix ...]     (prefixes below the suite's test/, as built-ins/Array)
// TEST262_BIN names the evaluator (default: the repo's bin/test262), TEST262_JOBS how many run at once.

import { spawn } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { availableParallelism } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const suite = join(here, ".suite");
const listFile = join(here, "failing.txt");
const binary = process.env.TEST262_BIN ?? join(here, "..", "..", "bin", "test262");
const jobs = Number(process.env.TEST262_JOBS ?? availableParallelism());
const deadlineMs = 30_000;
// For one evaluator, whatever a test does to the limits of its runtime: many run at once.
const memoryKiB = 524_288;

const args = process.argv.slice(2);
const update = args.includes("--update");
const verbose = args.includes("--verbose");
const prefixes = args.filter((a) => !a.startsWith("--"));

// Not in V8 as Cloudflare ships it, so no Worker can count on it.
const proposals = new Set([
  "ShadowRealm", "decorators", "source-phase-imports", "source-phase-imports-module-source", "import-defer", "export-defer",
  "import-text", "import-bytes", "immutable-arraybuffer", "nonextensible-applies-to-private", "await-dictionary",
  "error-stack-accessor", "Iterator.prototype.join", "regexp-buffer-boundaries", "legacy-regexp", "iterator-chunking",
  "iterator-includes", "joint-iteration", "canonical-tz",
]);
// BLADE has neither, and says so in docs/compatibility.md.
const absent = new Set(["Temporal", "SharedArrayBuffer", "Atomics", "Atomics.waitAsync", "Atomics.pause", "tail-call-optimization"]);

/** Why no Worker can be asked for this test, or undefined. */
const outOfScope = (path, meta, code) => {
  if (meta.flags.has("noStrict") || meta.flags.has("raw")) return "sloppy mode: a Worker is a module";
  if (meta.flags.has("module")) return "modules: BLADE links them itself";
  if (meta.flags.has("CanBlockIsTrue")) return "blocking";
  if (path.startsWith("intl402/") || path.startsWith("staging/")) return path.split("/")[0];
  if (meta.features.has("cross-realm") || /\$262\.(createRealm|evalScript|agent|AbstractModuleSource)|\$262\.IsHTMLDDA/.test(code)) return "a second realm";
  if (meta.features.has("dynamic-import") || meta.features.has("import.meta")) return "modules: BLADE links them itself";
  if (path.includes("/eval-code/") || /\(0, eval\)/.test(code) || /\b(eval|Function|FunctionConstructor|GeneratorFunction|AsyncFunction|AsyncGeneratorFunction)\s*\(/.test(code)) return "code from strings, which Workers refuse";
  for (const f of meta.features) {
    if (proposals.has(f)) return "proposals V8 does not ship";
    if (absent.has(f)) return f;
  }
};

const list = (yaml, key) => {
  const inline = new RegExp(`^${key}:\\s*\\[([^\\]]*)\\]`, "m").exec(yaml);
  if (inline) return inline[1].split(",").map((s) => s.trim()).filter(Boolean);
  const block = new RegExp(`^${key}:\\s*\\n((?:\\s+-.*\\n?)+)`, "m").exec(yaml);
  return block ? block[1].split("\n").map((s) => s.replace(/^\s*-\s*/, "").trim()).filter(Boolean) : [];
};

/** The code of a test, and what its comment block says about it. */
const parse = (text) => {
  const start = text.indexOf("/*---"), end = text.indexOf("---*/", start);
  const yaml = text.slice(start + 5, end).replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const negative = /^negative:\s*\n((?:[ \t]+.*\n?)+)/m.exec(yaml)?.[1];
  return {
    code: text.slice(0, start) + text.slice(end + 5),
    flags: new Set(list(yaml, "flags")),
    features: new Set(list(yaml, "features")),
    includes: list(yaml, "includes"),
    negative: negative && { phase: /phase:\s*(\w+)/.exec(negative)[1], type: /type:\s*(\w+)/.exec(negative)[1] },
  };
};

const harness = new Map();
const include = (name) => {
  if (!harness.has(name)) harness.set(name, readFileSync(join(suite, "harness", name), "utf8"));
  return harness.get(name);
};
// The suite's errors are no `Error`, so the interpreter cannot name an uncaught one: each says what it is when made.
const failures = include("sta.js").replace('this.message = message || "";', '$&\n  print("Test262Error: " + this.message);');

const language = stripTypeScriptTypes(readFileSync(join(here, "../../js/language.ts"), "utf8"));
const host = `
const print = (line) => { console.log(line); };
const $262 = { global: globalThis, gc() {}, detachArrayBuffer(buffer) { buffer.transfer(); } };
_defineGlobals({ print, $262 });
`;

/** The test, called with the global object as `this` if it uses that at its top: these are scripts, and an app never is. */
const body = (meta, text) => (/\bthis\b/.test(meta.code) && !meta.negative && !meta.flags.has("async") ? `(function () {${text}\n}).call(globalThis);` : text);

const program = (meta, text) => [
  '"use strict";', `(() => {${language}${host}})();`,
  include("assert.js"), failures, ...(meta.flags.has("async") ? [include("doneprintHandle.js")] : []),
  // The last value of a program is handed to its host, which takes no functions.
  ...meta.includes.map(include), body(meta, text), "void 0;",
].join("\n");

/** One evaluator process, started again when a program ends it. */
class Evaluator {
  #child;
  #answer;
  #start() {
    this.#child = spawn("sh", ["-c", `ulimit -v ${memoryKiB}; exec "$0"`, binary], { stdio: ["pipe", "pipe", "pipe"] });
    let text = "", errors = "";
    this.#child.stdout.setEncoding("utf8").on("data", (chunk) => {
      text += chunk;
      if (!text.endsWith("\n")) return;
      const line = text;
      text = "";
      this.#answer(JSON.parse(line));
    });
    this.#child.stderr.setEncoding("utf8").on("data", (chunk) => { errors += chunk; });
    this.#child.stdin.on("error", () => {});
    this.#child.on("close", (code, signal) => {
      this.#child = undefined;
      this.#answer?.({ ok: false, crashed: true, message: `CRASH: ${signal ?? code} ${errors.split("\n")[0]}`, logs: [] });
    });
  }
  async run(source) {
    if (!this.#child) this.#start();
    const bytes = Buffer.from(source);
    const { promise, resolve } = Promise.withResolvers();
    this.#answer = resolve;
    const timer = setTimeout(() => this.#child?.kill("SIGKILL"), deadlineMs);
    this.#child.stdin.write(Buffer.concat([Buffer.from(String(bytes.length).padStart(10, "0")), bytes]));
    const answer = await promise;
    clearTimeout(timer);
    this.#answer = undefined;
    return answer;
  }
  stop() { this.#child?.stdin.end(); }
}

/** Undefined when the test passed, else why not. */
const verdict = (meta, out) => {
  const [first] = (out.message.startsWith("Uncaught a non-data value") && out.logs.findLast((line) => line.startsWith("Test262Error: ")) || out.message).split("\n");
  if (out.crashed) return first;
  if (meta.negative) {
    if (out.ok) return `no ${meta.negative.type}`;
    return new RegExp(`\\b${meta.negative.type}\\b`).test(first) ? undefined : first;
  }
  if (!out.ok) return first;
  if (!meta.flags.has("async")) return undefined;
  const said = out.logs.filter((line) => line.startsWith("Test262:"));
  return said.length === 1 && said[0] === "Test262:AsyncTestComplete" ? undefined : said.join(" ") || "never done";
};

const root = join(suite, "test");
const files = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith(".js") && !e.name.includes("_FIXTURE"))
  .map((e) => relative(root, join(e.parentPath, e.name)))
  .filter((path) => prefixes.length === 0 || prefixes.some((p) => path.startsWith(p)))
  .sort();

const skipped = new Map(), failed = new Map();
let passed = 0, next = 0;
await Promise.all(Array.from({ length: jobs }, async () => {
  const evaluator = new Evaluator();
  while (next < files.length) {
    const path = files[next++];
    const text = readFileSync(join(root, path), "utf8");
    const meta = parse(text);
    const why = outOfScope(path, meta, meta.code);
    if (why) { skipped.set(why, (skipped.get(why) ?? 0) + 1); continue; }
    const problem = verdict(meta, await evaluator.run(program(meta, text)));
    if (problem === undefined) passed++;
    else failed.set(path, problem);
  }
  evaluator.stop();
}));

if (verbose) for (const [path, problem] of [...failed].sort()) console.log(`${path}\t${problem}`);
const known = new Set(update ? [] : readFileSync(listFile, "utf8").split("\n").filter(Boolean));
if (update) writeFileSync(listFile, [...failed.keys()].sort().join("\n") + "\n");
const ran = new Set(files);
const broken = [...failed.keys()].filter((p) => !update && !known.has(p)).sort();
const fixed = [...known].filter((p) => ran.has(p) && !failed.has(p));
for (const path of broken) console.error(`FAILS   ${path}\t${failed.get(path)}`);
for (const path of fixed) console.error(`PASSES  ${path}: take it out of failing.txt`);
for (const [why, count] of [...skipped].sort((a, b) => b[1] - a[1])) console.log(`${String(count).padStart(6)} not asked: ${why}`);
console.log(`test262: ${passed} of ${passed + failed.size} pass (${((100 * passed) / (passed + failed.size)).toFixed(2)}%)`);
process.exitCode = broken.length || fixed.length ? 1 : 0;
