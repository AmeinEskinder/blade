// Checks for `node:path`: normalization, joining, resolution and parsing, both flavors.
import path, { posix, win32, sep, delimiter, normalize, join, resolve, isAbsolute, relative, dirname, basename, extname, format, parse, toNamespacedPath, matchesGlob } from "node:path";
import posixOnly from "node:path/posix";
import { assert, eq, same, throws } from "./helpers.js";

export const checks = [
  ["normalize", () => {
    eq(normalize("a//b/../c"), "a/c");
    eq(normalize("/a/./b/"), "/a/b/");
    eq(normalize(""), ".");
    eq(normalize("a/b/"), "a/b/");
    eq(posix.normalize("a/../../b"), "../b");
  }],
  ["join", () => {
    eq(join("a", "b", "..", "c"), "a/c");
    eq(join("/a", "b"), "/a/b");
    eq(join(""), ".");
  }],
  ["resolve", () => {
    eq(resolve("/a", "b", "..", "c"), "/a/c");
    eq(resolve("/a", "/b"), "/b");
    eq(resolve("/a", "b"), "/a/b");
  }],
  ["isAbsolute and relative", () => {
    assert(isAbsolute("/a") && !isAbsolute("a"));
    eq(relative("/a/b", "/a/c"), "../c");
    eq(relative("/a/b/c", "/a/b"), "..");
    eq(relative("/a", "/a"), "");
    eq(relative("/a/b", "/a/b/c"), "c");
  }],
  ["dirname and basename", () => {
    eq(dirname("/a/b/c.txt"), "/a/b");
    eq(dirname("a"), ".");
    eq(dirname("/"), "/");
    eq(basename("/a/b/c.txt"), "c.txt");
    eq(basename("/a/b/c.txt", ".txt"), "c");
    eq(basename("/a/b/"), "b");
    eq(extname("a.tar.gz"), ".gz");
    eq(extname(".bashrc"), "");
    eq(extname("a."), ".");
  }],
  ["parse and format", () => {
    same(parse("/a/b.c"), { root: "/", dir: "/a", base: "b.c", ext: ".c", name: "b" });
    eq(format({ dir: "/a", base: "b.c" }), "/a/b.c");
    eq(format({ root: "/", name: "b", ext: ".c" }), "/b.c");
    eq(format(parse("/x/y.z")), "/x/y.z");
  }],
  ["separators", () => {
    eq(sep, "/");
    eq(delimiter, ":");
    eq(toNamespacedPath("/a"), "/a");
    eq(typeof matchesGlob, "function");
  }],
  ["posix identity", () => {
    assert(posixOnly === posix || posixOnly.sep === "/");
    eq(posixOnly.normalize("a/./b"), "a/b");
    eq(win32.sep, "\\");
    eq(win32.delimiter, ";");
    eq(win32.normalize("a\\b\\..\\c"), "a\\c");
    eq(win32.join("c:\\a", "b"), "c:\\a\\b");
    eq(win32.isAbsolute("c:\\a"), true);
    eq(win32.isAbsolute("\\a"), true);
    eq(win32.isAbsolute("a"), false);
    eq(win32.basename("c:\\a\\b.txt"), "b.txt");
    eq(win32.extname("a.TXT"), ".TXT");
    eq(win32.dirname("c:\\a\\b"), "c:\\a");
    eq(win32.relative("c:\\a\\b", "c:\\a\\c"), "..\\c");
    eq(win32.toNamespacedPath("c:\\a"), "\\\\?\\c:\\a");
    eq(win32.resolve("c:\\a", "b"), "c:\\a\\b");
  }],
  ["refusals", async () => {
    await throws(() => path.normalize(3), TypeError);
    await throws(() => matchesGlob("*.js"), Error);
  }],
];

export const meta = () => ({ sep, delimiter, winSep: win32.sep });
