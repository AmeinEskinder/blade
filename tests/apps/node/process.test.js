// Checks for `node:process`: identity, env, ticks and builtins.
import process, { env, version, versions, platform, arch, argv, pid, nextTick, hrtime, cwd, umask, memoryUsage, getBuiltinModule, exitCode, title } from "node:process";
import { assert, check, eq, same, throws, throwsCode } from "./helpers.js";

export const checks = [
  ["identity", () => {
    assert(version.startsWith("v"));
    assert(typeof versions.node === "string" && versions.node.length > 0);
    eq(platform, "linux");
    eq(arch, "x64");
    assert(Array.isArray(argv));
    eq(typeof pid, "number");
    eq(typeof title, "string");
    eq(typeof exitCode, "undefined");
    assert(typeof cwd() === "string" && cwd().length > 0);
    eq(umask(), 18);
    assert(typeof memoryUsage().rss === "number" && typeof memoryUsage().heapUsed === "number");
    assert(typeof hrtime()[0] === "number");
    assert(typeof hrtime.bigint() === "bigint");
    eq(typeof uptimeOf(), "number");
  }],
  ["env", () => {
    eq(env.FOO, "bar");
    eq(env.NUM, "3");
    eq(env.EMPTY, "");
    eq(process.env.FOO, "bar");
  }],
  ["nextTick runs callbacks in order", async () => {
    const order = [];
    process.nextTick(() => order.push("tick"));
    nextTick(() => order.push("tick2"), "ignored");
    await new Promise((r) => setTimeout(r, 5));
    same(order, ["tick", "tick2"]);
  }],
  ["getBuiltinModule", () => {
    assert(getBuiltinModule("node:buffer") !== undefined);
    eq(getBuiltinModule("buffer") !== undefined, true);
    eq(getBuiltinModule("node:nope"), undefined);
  }],
  ["refusals", () => {
    assert(typeof process.binding === "function");
    assert(typeof process.kill === "function");
    try { process.binding("x"); } catch (e) { check(String(e && e.message).length > 0); }
  }]
];

const uptimeOf = () => process.uptime();

export const meta = () => ({
  version, node: versions.node, platform, cwd: cwd(), versions, title, argv,
});
