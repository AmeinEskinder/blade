import fs, { Dirent, Stats, constants, promises } from "node:fs";
import fsp, { readFile, writeFile } from "node:fs/promises";
import { Buffer } from "node:buffer";
import { once } from "node:events";
import { assert, eq, throwsCode } from "./helpers.js";

// Node runs this on a real disk. Never touch a name outside the fresh directory.
const temporary = (run) => async () => {
  const dir = fs.mkdtempSync("/tmp/blade-node-");
  try { await run(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};

export const checks = [
  ["binary files, directories and statistics", temporary(async (dir) => {
    assert(process.getBuiltinModule("node:fs").readFileSync === fs.readFileSync);
    const file = dir + "/a/b/data";
    fs.mkdirSync(dir + "/a/b", { recursive: true });
    fs.writeFileSync(file, Buffer.from([0, 255, 7]));
    fs.appendFileSync(file, "42", "hex");
    eq([...fs.readFileSync(file)], [0, 255, 7, 66]);
    const stat = fs.statSync(file);
    assert(stat instanceof Stats && stat.isFile() && !stat.isDirectory());
    eq(stat.size, 4);
    assert(fs.statSync(dir).isDirectory());
    const [ent] = fs.readdirSync(dir + "/a/b", { withFileTypes: true });
    assert(ent instanceof Dirent && ent.isFile());
    eq(ent.name, "data");
    fs.copyFileSync(file, dir + "/copy");
    fs.renameSync(dir + "/copy", dir + "/moved");
    eq(fs.readFileSync(dir + "/moved", "hex"), "00ff0742");
    fs.unlinkSync(dir + "/moved");
    assert(!fs.existsSync(dir + "/moved"));
  })],
  ["file descriptors and positions", temporary(async (dir) => {
    const fd = fs.openSync(dir + "/file", constants.O_CREAT | constants.O_EXCL | constants.O_RDWR);
    try {
      eq(fs.writeSync(fd, "abc"), 3);
      eq(fs.writeSync(fd, Buffer.from("123"), 1, 2, 1), 2);
      const data = Buffer.alloc(6);
      eq(fs.readSync(fd, data, 1, 4, 0), 3);
      eq(data.toString("hex"), "006132330000");
      eq(fs.fstatSync(fd).size, 3);
    } finally { fs.closeSync(fd); }
    await throwsCode(() => fs.fstatSync(fd), "EBADF");
  })],
  ["relative symbolic links", temporary(async (dir) => {
    fs.writeFileSync(dir + "/target", "here");
    fs.symlinkSync("target", dir + "/link");
    assert(fs.lstatSync(dir + "/link").isSymbolicLink());
    assert(fs.statSync(dir + "/link").isFile());
    eq(fs.readlinkSync(dir + "/link"), "target");
    eq(fs.realpathSync(dir + "/link"), dir + "/target");
    eq(fs.readFileSync(dir + "/link", "utf8"), "here");
    fs.unlinkSync(dir + "/link");
    assert(fs.existsSync(dir + "/target"));
  })],
  ["promises and FileHandle", temporary(async (dir) => {
    assert(promises === fs.promises && readFile === promises.readFile);
    await promises.mkdir(dir + "/d");
    const file = dir + "/d/a";
    await writeFile(file, "abc");
    await fsp.appendFile(file, "def");
    eq(await promises.readFile(file, "utf8"), "abcdef");
    eq(fs.globSync("d/*", { cwd: dir }), ["d/a"]);
    const matches = [];
    for await (const name of fsp.glob("**/a", { cwd: dir })) matches.push(name);
    eq(matches, ["d/a"]);
    const h = await promises.open(file, "r+");
    try {
      eq((await h.stat()).size, 6);
      const buf = Buffer.alloc(2);
      eq((await h.read(buf, 0, 2, 2)).bytesRead, 2);
      eq(buf.toString(), "cd");
      eq((await h.write(Buffer.from("XY"), 0, 2, 1)).bytesWritten, 2);
    } finally { await h.close(); }
    eq(await readFile(file, "utf8"), "aXYdef");
    await promises.copyFile(file, dir + "/copy");
    await promises.rename(dir + "/copy", dir + "/renamed");
    eq((await fsp.readdir(dir)).sort(), ["d", "renamed"]);
    await promises.unlink(dir + "/renamed");
    await fsp.rm(dir + "/d", { recursive: true });
    eq(await fsp.readdir(dir), []);
  })],
  ["callback overloads", temporary(async (dir) => {
    const path = dir + "/file";
    const call = (fn, ...args) => new Promise((resolve, reject) =>
      fn(...args, (error, value) => error ? reject(error) : resolve(value)));
    await call(fs.writeFile, path, "hello");
    await call(fs.appendFile, path, "!");
    eq(await call(fs.readFile, path, "utf8"), "hello!");
    await throwsCode(() => call(fs.stat, dir + "/gone"), "ENOENT");
  })],
  ["streams and inclusive ranges", temporary(async (dir) => {
    const path = dir + "/stream";
    const out = fs.createWriteStream(path);
    const finished = once(out, "finish");
    out.write("hello");
    out.end(" world");
    await finished;
    eq(out.bytesWritten, 11);
    const input = fs.createReadStream(path, { start: 1, end: 7, highWaterMark: 3 });
    const chunks = [];
    for await (const chunk of input) chunks.push(chunk);
    eq(Buffer.concat(chunks).toString(), "ello wo");
  })],
  ["system errors", temporary(async (dir) => {
    const file = dir + "/a";
    fs.writeFileSync(file, "a");
    await throwsCode(() => fs.readFileSync(dir + "/missing"), "ENOENT");
    await throwsCode(() => fs.writeFileSync(file, "b", { flag: "wx" }), "EEXIST");
    await throwsCode(() => fs.readFileSync(dir), "EISDIR");
    await throwsCode(() => fsp.readdir(file), "ENOTDIR");
    await throwsCode(() => fs.readlinkSync(file), "EINVAL");
    await throwsCode(() => fsp.readFile(dir + "/missing"), "ENOENT");
    eq(fs.statSync(dir + "/missing", { throwIfNoEntry: false }), undefined);
  })],
];

export const meta = () => ({
  access: [constants.F_OK, constants.R_OK, constants.W_OK, constants.X_OK],
  flags: [constants.O_RDONLY, constants.O_WRONLY, constants.O_RDWR, constants.O_CREAT, constants.O_EXCL,
    constants.O_APPEND, constants.O_TRUNC, constants.O_DIRECTORY, constants.O_NOFOLLOW, constants.O_NONBLOCK],
  types: [constants.S_IFDIR, constants.S_IFREG, constants.S_IFLNK],
});

// These run only inside the Workers. Concurrent requests use the very same path.
export async function isolate(token) {
  const file = "/tmp/invocation";
  assert(!fs.existsSync(file));
  fs.writeFileSync(file, token);
  await scheduler.wait(20);
  return fs.readFileSync(file, "utf8");
}

// BLADE has a smaller, explicit budget than workerd. An unlinked but open
// inode must continue to consume space until close, then release it.
export async function limits() {
  const fd = fs.openSync("/tmp/held", "w+");
  fs.unlinkSync("/tmp/held");
  const block = Buffer.alloc(1024 * 1024);
  fs.writeSync(fd, block);
  fs.writeSync(fd, Buffer.from("abc"), 0, 3, block.length - 1);
  const boundary = Buffer.alloc(4);
  eq(fs.readSync(fd, boundary, 0, 4, block.length - 2), 4);
  eq([...boundary], [0, 97, 98, 99]);
  fs.ftruncateSync(fd, block.length);
  await throwsCode(() => fs.writeSync(fd, block, 0, 1, 16 * 1024 * 1024), "ENOSPC");
  for (let i = 0; i < 15; i++) {
    fs.writeFileSync("/tmp/" + i, block);
    await scheduler.wait(0);
  }
  await throwsCode(() => fs.appendFileSync("/tmp/0", "x"), "ENOSPC");
  fs.closeSync(fd);
  fs.appendFileSync("/tmp/0", "x");
  for (let i = 15; i < 4096; i++) {
    fs.writeFileSync("/tmp/" + i, "");
    if (i % 64 === 0) await scheduler.wait(0);
  }
  await throwsCode(() => fs.mkdirSync("/tmp/extra"), "ENOSPC");
  fs.unlinkSync("/tmp/0");
  fs.mkdirSync("/tmp/extra");
  return "ok";
}
