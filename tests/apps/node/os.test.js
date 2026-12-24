// Checks for `node:os`: the sandboxed values workerd reports.
import os, { EOL, devNull, arch, platform, tmpdir, hostname, homedir, type, release, version, machine, endianness, cpus, totalmem, freemem, uptime, loadavg, networkInterfaces, userInfo, constants as osConstants } from "node:os";
import { assert, check, eq, same, throws, throwsCode } from "./helpers.js";

export const checks = [
  ["os values", () => {
    eq(EOL, "\n");
    eq(devNull, "/dev/null");
    eq(arch(), "x64");
    eq(platform(), "linux");
    eq(type(), "Linux");
    assert(typeof release() === "string");
    assert(typeof version() === "string");
    assert(typeof tmpdir() === "string" && tmpdir().length > 0);
    assert(typeof hostname() === "string");
    assert(typeof homedir() === "string");
    eq(machine(), "x86_64");
    eq(endianness(), "LE");
    assert(Array.isArray(cpus()));
    assert(totalmem() >= 0 && freemem() >= 0 && uptime() >= 0);
    assert(Array.isArray(loadavg()) && loadavg().length === 3);
    assert(typeof networkInterfaces() === "object");
    assert(typeof userInfo() === "object");
    eq(typeof os.availableParallelism(), "number");
  }],
  ["os refuses", async () => {
    assert(typeof os.getPriority() === "number");
    try {
      userInfo({ encoding: "nope" });
    } catch (e) {
      check(e.code === "ERR_INVALID_ARG_VALUE");
    }
  }]
];

export const meta = () => ({
  release: release(), version: version(), hostname: hostname(), tmpdir: tmpdir(),
  user: userInfo(), ifaces: networkInterfaces(), cpuCount: cpus().length,
});
