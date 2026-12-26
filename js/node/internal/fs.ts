// The filesystem is a tree of VM objects. Only names under a writable directory can
// change. An open file survives losing its last name and still counts against the VM.
import { Readable, Writable } from "node:stream";
import type { Done } from "node:internal/stream_state";
import { readableToWeb } from "node:internal/stream_web";

import { Buffer } from "node:buffer";
import { coded, invalidArgType, invalidArgValue, outOfRange } from "node:internal/errors";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import posix from "node:constants";
import { constants as os } from "node:os";

// Workerd uses Linux open flags and errno values. The legacy node:constants
// table has Darwin open flags, even on a Linux host.
export const constants: Record<string, number> = {
  O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_EXCL: 128, O_NOCTTY: 256,
  O_TRUNC: 512, O_APPEND: 1024, O_NONBLOCK: 2048, O_DSYNC: 4096, O_DIRECT: 16384,
  O_DIRECTORY: 65536, O_NOFOLLOW: 131072, O_NOATIME: 262144, O_SYNC: 1052672,
  EXTENSIONLESS_FORMAT_JAVASCRIPT: 0, EXTENSIONLESS_FORMAT_WASM: 1,
};
for (const [name, value] of Object.entries(posix)) {
  if (typeof value === "number" && /^(COPYFILE_|[FRWX]_OK$|S_|UV_)/.test(name)) constants[name] = value;
}
const errno = os.errno as Record<string, number>;

const messages = {
  EBADF: "bad file descriptor", EEXIST: "file already exists", EINVAL: "invalid argument",
  EISDIR: "illegal operation on a directory", ELOOP: "too many symbolic links encountered",
  EMFILE: "too many open files", ENAMETOOLONG: "name too long", ENOENT: "no such file or directory",
  ENOSPC: "no space left on device", ENOTDIR: "not a directory", ENOTEMPTY: "directory not empty",
  EPERM: "operation not permitted",
};
export function fail(code: keyof typeof messages, syscall: string, path?: string): never {
  const message = messages[code] + (path === undefined ? "" : ", " + syscall + " '" + path + "'");
  throw Object.assign(new Error(message), { code, errno: -errno[code], syscall, path });
}

export type Path = string | Uint8Array | URL;
export type Data = string | ArrayBufferView;
export type Flags = number | string;
export interface Options {
  encoding?: string | null;
  flag?: Flags;
  recursive?: boolean;
  force?: boolean;
  withFileTypes?: boolean;
  throwIfNoEntry?: boolean;
  bigint?: boolean;
  signal?: AbortSignal;
}
export type Encoding = Options | string | null;
export const encoding = (options?: Encoding): string | undefined =>
  typeof options === "string" ? options : options?.encoding ?? undefined;

const MAX_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 4096;
const MAX_FDS = 4096;
let bytes = 0;
let entries = 0;
let nextFd = 3;

interface Directory {
  kind: "dir";
  children: Map<string, Inode>;
  readonly: boolean;
}
interface File {
  kind: "file";
  blocks: Uint8Array<ArrayBuffer>[];
  size: number;
  readonly: boolean;
  refs: number;
  links: number;
}
interface Link { kind: "link"; target: string }
interface Device { kind: "device"; name: string }
type Inode = Directory | File | Link | Device;
const directory = (readonly: boolean): Directory => ({ kind: "dir", children: new Map(), readonly });
// A file can be larger than Bless's limit on an individual ArrayBuffer.
// Only the final block is partial, so an append grows at most that block.
const BLOCK = 1024 * 1024;
const storage = (length: number) => new Uint8Array(new ArrayBuffer(length, { maxByteLength: BLOCK }));
function file(source?: string): File {
  const blocks: Uint8Array<ArrayBuffer>[] = [];
  const data = source === undefined ? undefined : Buffer.from(source);
  if (data) for (let i = 0; i < data.length; i += BLOCK) blocks.push(data.subarray(i, i + BLOCK));
  return { kind: "file", blocks, size: data?.length ?? 0, readonly: source !== undefined, refs: 1, links: 1 };
}

const dev = directory(true);
for (const name of ["null", "zero", "full", "random"]) dev.children.set(name, { kind: "device", name });
const bundle = directory(true);
for (const [path, text] of __fsHost.bundle()) {
  const parts = path.split("/");
  const name = parts.pop()!;
  let parent = bundle;
  for (const part of parts) {
    if (!part || part === ".") continue;
    const sub = parent.children.get(part) ?? directory(true);
    if (sub.kind !== "dir") fail("ENOTDIR", "bundle", path);
    parent.children.set(part, sub);
    parent = sub;
  }
  parent.children.set(name, file(text));
}

function release(node: Inode): void {
  if (node.kind === "file" && !node.readonly && --node.refs === 0) {
    bytes -= node.size;
    entries--;
  }
}

// Iterative even for a directory tree deep enough to exhaust the JS stack.
function discard(node: Inode): void {
  const stack = [node];
  while (stack.length) {
    const item = stack.pop()!;
    if (item.kind === "file") {
      // The final entry remains charged while a descriptor holds the file.
      if (--item.links > 0) entries--;
      release(item);
    } else {
      entries--;
      if (item.kind === "link") bytes -= Buffer.byteLength(item.target);
      if (item.kind === "dir") {
        for (const child of item.children.values()) stack.push(child);
        item.children.clear();
      }
    }
  }
}

const roots = new WeakMap<FsScope, Directory>();
function root(): Directory {
  const scope = __fsHost.current();
  const found = roots.get(scope);
  if (found) return found;
  const top = directory(true);
  const tmp = directory(false);
  top.children.set("bundle", bundle);
  top.children.set("tmp", tmp);
  top.children.set("dev", dev);
  roots.set(scope, top);
  scope.dispose = () => {
    for (const child of tmp.children.values()) discard(child);
    tmp.children.clear();
    roots.delete(scope);
  };
  return top;
}

function pathString(path: Path): string {
  const value = path instanceof URL ? fileURLToPath(path) : path instanceof Uint8Array ? Buffer.from(path).toString() : path;
  if (typeof value !== "string") throw invalidArgType("path", "string, Buffer or URL", path);
  if (value.includes("\0")) throw invalidArgValue("path", path);
  if (value.length > 4096 || Buffer.byteLength(value) > 4096) fail("ENAMETOOLONG", "resolve", value);
  return value;
}

interface Location {
  path: string;
  parent: Directory;
  name: string;
  node?: Inode;
}

// Always return the actual parent of the last component, including after following
// a link into /bundle. A dangling final link can still be the target of an open.
function locate(input: Path, op: string, follow = true): Location {
  let path = resolve("/bundle", pathString(input));
  for (let links = 0; links <= 40; links++) {
    if (path.length > 4096) fail("ENAMETOOLONG", op, path);
    let parent = root();
    if (path === "/") return { parent, path, name: "", node: parent };
    const parts = path.slice(1).split("/");
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i];
      const last = i === parts.length - 1;
      const node = parent.children.get(name);
      if (node?.kind === "link" && (!last || follow)) {
        const base = "/" + parts.slice(0, i).join("/");
        path = resolve(base, node.target, ...parts.slice(i + 1));
        break;
      }
      if (last) return { parent, path, name, node };
      if (!node) fail("ENOENT", op, path);
      if (node.kind !== "dir") fail(op === "stat" || op === "lstat" ? "ENOENT" : "ENOTDIR", op, path);
      parent = node;
    }
  }
  fail("ELOOP", op, path);
}

function writable(loc: Location, op: string): void {
  if (loc.parent.readonly || !__fsHost.current().refs) fail("EPERM", op, loc.path);
}

function add(loc: Location, node: Inode, op: string): void {
  if (loc.node) fail("EEXIST", op, loc.path);
  writable(loc, op);
  const size = node.kind === "link" ? Buffer.byteLength(node.target) : 0;
  if (entries >= MAX_ENTRIES || bytes + size > MAX_BYTES) fail("ENOSPC", op, loc.path);
  if (Buffer.byteLength(loc.name) > 255) fail("ENAMETOOLONG", op, loc.path);
  loc.parent.children.set(loc.name, node);
  entries++;
  bytes += size;
}

function lookup(path: Path, op: string, follow = true): Inode {
  const loc = locate(path, op, follow);
  return loc.node ?? fail("ENOENT", op, loc.path);
}

export function existsSync(path: Path): boolean {
  try { return !!locate(path, "stat").node; } catch { return false; }
}
export function accessSync(path: Path, mode = 0): void {
  const node = lookup(path, "access");
  if ((mode & 1) || ((mode & 2) && "readonly" in node && node.readonly)) fail("ENOENT", "access", pathString(path));
}
export function realpathSync(path: Path, options?: Encoding): string | Buffer {
  const loc = locate(path, "realpath");
  if (!loc.node) fail("ENOENT", "realpath", loc.path);
  return encoding(options) === "buffer" ? Buffer.from(loc.path) : loc.path;
}
realpathSync.native = realpathSync;

export function mkdirSync(path: Path, options?: Options | number): string | undefined {
  const recursive = typeof options === "object" && options?.recursive;
  if (!recursive) {
    add(locate(path, "mkdir", false), directory(false), "mkdir");
    return;
  }
  const absolute = resolve("/bundle", pathString(path));
  let first: string | undefined;
  let part = "";
  for (const name of absolute.slice(1).split("/")) {
    part += "/" + name;
    const loc = locate(part, "mkdir");
    if (loc.node) {
      if (loc.node.kind !== "dir") fail("EEXIST", "mkdir", part);
    } else {
      add(loc, directory(false), "mkdir");
      first ??= part;
    }
  }
  return first;
}

let temp = 0;
export function mkdtempSync(prefix: Path, options?: Encoding): string | Buffer {
  let path: string;
  do { path = pathString(prefix) + temp++; } while (existsSync(path));
  mkdirSync(path);
  return encoding(options) === "buffer" ? Buffer.from(path) : path;
}

export function linkSync(from: Path, to: Path): void {
  const node = lookup(from, "link");
  if (node.kind !== "file" || node.readonly) fail("EPERM", "link", pathString(from));
  add(locate(to, "link", false), node, "link");
  node.refs++;
  node.links++;
}
export function symlinkSync(target: Path, path: Path): void {
  add(locate(path, "symlink", false), { kind: "link", target: pathString(target) }, "symlink");
}
export function readlinkSync(path: Path, options?: Encoding): string | Buffer {
  const node = lookup(path, "readlink", false);
  if (node.kind !== "link") fail("EINVAL", "readlink");
  return encoding(options) === "buffer" ? Buffer.from(node.target) : node.target;
}

function remove(path: Path, op: string, options?: Options): void {
  let loc: Location;
  try {
    loc = locate(path, op, false);
    if (!loc.node) fail("ENOENT", op, loc.path);
  } catch (e) {
    if (options?.force && e instanceof Error && "code" in e && e.code === "ENOENT") return;
    throw e;
  }
  if (loc.node.kind === "dir") {
    if (op === "unlink") fail("EISDIR", op, loc.path);
    writable(loc, op);
    if (!options?.recursive && loc.node.children.size) fail("ENOTEMPTY", op, loc.path);
  } else if (op === "rmdir") fail("ENOTDIR", op, loc.path);
  writable(loc, op);
  loc.parent.children.delete(loc.name);
  discard(loc.node);
}
export const rmSync = (path: Path, options?: Options) => remove(path, "rm", options);
export const unlinkSync = (path: Path) => remove(path, "unlink");
export const rmdirSync = (path: Path, options?: Options) => remove(path, "rmdir", options);

export function renameSync(from: Path, to: Path): void {
  const src = locate(from, "rename", false);
  const dest = locate(to, "rename", false);
  if (!src.node) fail("ENOENT", "rename", src.path);
  writable(src, "rename");
  writable(dest, "rename");
  if (src.node === dest.node) return;
  if (dest.path.startsWith(src.path + "/")) fail("EINVAL", "rename", dest.path);
  if (Buffer.byteLength(dest.name) > 255) fail("ENAMETOOLONG", "rename", dest.path);
  if (dest.node) {
    if (dest.node.kind === "dir") {
      if (src.node.kind !== "dir") fail("EISDIR", "rename", dest.path);
      if (dest.node.children.size) fail("ENOTEMPTY", "rename", dest.path);
    } else if (src.node.kind === "dir") fail("ENOTDIR", "rename", dest.path);
    discard(dest.node);
  }
  dest.parent.children.set(dest.name, src.node);
  src.parent.children.delete(src.name);
}

class Kind {
  #kind: Inode["kind"];
  constructor(kind: Inode["kind"]) { this.#kind = kind; }
  isFile(): boolean { return this.#kind === "file"; }
  isDirectory(): boolean { return this.#kind === "dir"; }
  isSymbolicLink(): boolean { return this.#kind === "link"; }
  isCharacterDevice(): boolean { return this.#kind === "device"; }
  isBlockDevice(): boolean { return false; }
  isFIFO(): boolean { return false; }
  isSocket(): boolean { return false; }
}
export class Dirent extends Kind {
  name: string | Buffer;
  parentPath: string;
  constructor(node: Inode, name: string | Buffer, parent: string) {
    super(node.kind);
    this.name = name;
    this.parentPath = parent;
  }
  get path(): string { return this.parentPath; }
}
export class Stats extends Kind {
  dev: number;
  ino = 0;
  mode: number;
  nlink = 1;
  uid = 0;
  gid = 0;
  rdev = 0;
  size: number;
  blksize = 0;
  blocks = 0;
  atimeMs = 0;
  mtimeMs = 0;
  ctimeMs = 0;
  birthtimeMs = 0;
  atime = new Date(0);
  mtime = new Date(0);
  ctime = new Date(0);
  birthtime = new Date(0);
  constructor(node: Inode, options?: Options) {
    super(node.kind);
    this.size = node.kind === "file" ? node.size : 0;
    this.dev = node.kind === "device" ? 1 : 0;
    const type = { dir: 0o40000, file: 0o100000, device: 0o20000, link: 0o120000 };
    this.mode = type[node.kind] | (node.kind === "link" || ("readonly" in node && node.readonly) ? 0o444 : 0o666);
    if (options?.bigint) {
      for (const [name, value] of Object.entries(this)) if (typeof value === "number") Reflect.set(this, name, BigInt(value));
      Object.assign(this, { atimeNs: 0n, mtimeNs: 0n, ctimeNs: 0n, birthtimeNs: 0n });
    }
  }
}
function stat(path: Path, options: Options | undefined, follow: boolean): Stats | undefined {
  try { return new Stats(lookup(path, follow ? "stat" : "lstat", follow), options); }
  catch (e) {
    if (options?.throwIfNoEntry === false && e instanceof Error && "code" in e && e.code === "ENOENT") return;
    throw e;
  }
}
export const statSync = (path: Path, options?: Options) => stat(path, options, true);
export const lstatSync = (path: Path, options?: Options) => stat(path, options, false);
export function readdirSync(path: Path, options?: Encoding): (Dirent | string | Buffer)[] {
  const dir = lookup(path, "readdir");
  const base = pathString(path);
  if (dir.kind !== "dir") fail("ENOTDIR", "readdir", base);
  const opts = typeof options === "object" ? options : null;
  const out: (Dirent | string | Buffer)[] = [];
  const queue = [{ dir, prefix: "" }];
  for (const item of queue) {
    for (const [name, node] of item.dir.children) {
      const text = opts?.withFileTypes ? name : item.prefix + name;
      const value = encoding(options) === "buffer" ? Buffer.from(text) : text;
      out.push(opts?.withFileTypes ? new Dirent(node, value, item.prefix ? resolve(base, item.prefix) : base) : value);
      if (opts?.recursive && node.kind === "dir") queue.push({ dir: node, prefix: item.prefix + name + "/" });
    }
  }
  return out;
}

interface GlobOptions {
  cwd?: Path;
  withFileTypes?: boolean;
  exclude?: string[] | ((entry: string | Dirent) => boolean);
}

// A single star stays in one component. A double star may also match no
// directories. Workerd matches relative names, including leading dots.
function globPattern(pattern: string): RegExp {
  const quote = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const source = pattern.replace(/^\.\//, "").replace(/\*\*\/|\*\*|\*|\?|\{[^{}]*\}|[.+^$()|[\]{}\\]/g, token => {
    if (token === "**/") return "(?:.*/)?";
    if (token === "**") return ".*";
    if (token === "*") return "[^/]*";
    if (token === "?") return "[^/]";
    if (token.startsWith("{") && token.endsWith("}")) return "(?:" + token.slice(1, -1).split(",").map(quote).join("|") + ")";
    return quote(token);
  });
  return new RegExp("^" + source + "$");
}

export function globSync(pattern: string | string[], options: GlobOptions = {}): (string | Dirent)[] {
  const cwd = resolve("/bundle", pathString(options.cwd ?? "."));
  const root = lookup(cwd, "glob");
  if (root.kind !== "dir") return [];
  const matches = (typeof pattern === "string" ? [pattern] : pattern).map(globPattern);
  const exclude = options.exclude;
  const skip = Array.isArray(exclude) ? exclude.map(globPattern) : [];
  const out: (string | Dirent)[] = [];
  const queue = [{ dir: root, path: cwd, prefix: "" }];
  for (const { dir, path, prefix } of queue) {
    for (const [name, child] of dir.children) {
      const relative = prefix + name;
      const entry = options.withFileTypes ? new Dirent(child, name, path) : relative;
      if (typeof exclude === "function" ? exclude(entry) : skip.some(re => re.test(relative))) continue;
      if (matches.some(re => re.test(relative))) out.push(entry);
      if (child.kind === "dir") queue.push({ dir: child, path: resolve(path, name), prefix: relative + "/" });
    }
  }
  return out;
}

interface Descriptor {
  node: Inode;
  position: number;
  append: boolean;
}
const descriptors = new Map<number, Descriptor>();
for (const fd of [0, 1, 2]) descriptors.set(fd, { node: { kind: "device", name: "null" }, position: 0, append: false });
const descriptor = (fd: number, op: string): Descriptor => descriptors.get(fd) ?? fail("EBADF", op);

const { O_RDONLY, O_RDWR, O_WRONLY, O_CREAT, O_APPEND, O_EXCL, O_TRUNC, O_DIRECTORY, O_NOFOLLOW } = constants;
function parseFlags(flags: Flags): number {
  if (typeof flags === "number") return flags;
  if (!/^(r[s+]*|[aw][xs+]*|x[aw]\+?|sr\+?)$/.test(flags)) throw invalidArgValue("flags", flags);
  const write = flags.includes("w"), append = flags.includes("a");
  return (flags.includes("+") ? O_RDWR : write || append ? O_WRONLY : O_RDONLY)
    | (write ? O_TRUNC | O_CREAT : 0) | (append ? O_APPEND | O_CREAT : 0) | (flags.includes("x") ? O_EXCL : 0);
}

function resize(node: File, length: number, op: string): void {
  if (node.readonly) fail("EPERM", op);
  if (!Number.isSafeInteger(length) || length < 0) fail("EINVAL", op);
  const delta = length - node.size;
  if (delta === 0) return;
  if (bytes + delta > MAX_BYTES) fail("ENOSPC", op);
  const blocks = node.blocks;
  const count = Math.ceil(length / BLOCK);
  if (delta < 0) {
    blocks.length = count;
    if (length % BLOCK) {
      const last = storage(length % BLOCK);
      last.set(blocks[count - 1].subarray(0, last.length));
      blocks[count - 1] = last;
    }
  } else {
    const last = blocks.at(-1);
    if (last && last.length < BLOCK) last.buffer.resize(Math.min(BLOCK, last.length + delta));
    while (blocks.length < count) blocks.push(storage(Math.min(BLOCK, length - blocks.length * BLOCK)));
  }
  node.size = length;
  bytes += delta;
}

function openFile(path: Path, flags: Flags, op: string): Descriptor {
  const bits = parseFlags(flags);
  const exclusive = !!(bits & O_CREAT && bits & O_EXCL);
  const loc = locate(path, op, !(bits & O_NOFOLLOW) && !exclusive);
  let node = loc.node;
  if (node && exclusive) fail("EEXIST", op, loc.path);
  if (node?.kind === "link") fail("ELOOP", op, loc.path);
  if (!node) {
    if (!(bits & O_CREAT)) fail("ENOENT", op, loc.path);
    node = file();
    add(loc, node, op);
  }
  if (bits & O_DIRECTORY && node.kind !== "dir") fail("ENOTDIR", op, loc.path);
  if (bits & (O_WRONLY | O_RDWR | O_TRUNC | O_APPEND)) {
    if (node.kind === "dir") fail("EISDIR", op, loc.path);
    if (node.kind === "file" && node.readonly) fail("EPERM", op, loc.path);
  }
  if (bits & O_TRUNC && node.kind === "file") resize(node, 0, op);
  return { node, position: 0, append: !!(bits & O_APPEND) };
}

export function openSync(path: Path, flags: Flags = "r"): number {
  if (descriptors.size >= MAX_FDS) fail("EMFILE", "open");
  const desc = openFile(path, flags, "open");
  if (desc.node.kind === "file" && !desc.node.readonly) desc.node.refs++;
  const fd = nextFd++;
  descriptors.set(fd, desc);
  return fd;
}
export function closeSync(fd: number): void {
  const desc = descriptors.get(fd);
  if (!desc) return;
  descriptors.delete(fd);
  release(desc.node);
}
export function fstatSync(fd: number, options?: Options): Stats {
  return new Stats(descriptor(fd, "fstat").node, options);
}
export function fsyncSync(fd: number): void { descriptor(fd, "fsync"); }
export const fdatasyncSync = fsyncSync;
export function ftruncateSync(fd: number, length = 0): void {
  const { node } = descriptor(fd, "ftruncate");
  if (node.kind !== "file") fail("EINVAL", "ftruncate");
  resize(node, length, "ftruncate");
}
export function truncateSync(path: Path | number, length = 0): void {
  if (typeof path === "number") return ftruncateSync(path, length);
  const node = lookup(path, "truncate");
  if (node.kind !== "file") fail("EISDIR", "truncate", pathString(path));
  resize(node, length, "truncate");
}

export interface RangeOptions { offset?: number; length?: number; position?: number | null }
function range(buffer: ArrayBufferView, offset = 0, length = buffer.byteLength - offset): Uint8Array {
  if (!ArrayBuffer.isView(buffer)) throw invalidArgType("buffer", "Buffer or TypedArray", buffer);
  if (!Number.isInteger(offset) || offset < 0 || offset > buffer.byteLength) throw outOfRange("offset", "within buffer", offset);
  if (!Number.isInteger(length) || length < 0 || length > buffer.byteLength - offset) throw outOfRange("length", "within buffer", length);
  return new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length);
}
function start(desc: Descriptor, position?: number | null): number {
  if (position == null || position === -1) return desc.position;
  if (!Number.isSafeInteger(position) || position < 0) throw outOfRange("position", ">= 0", position);
  return position;
}
export function readSync(fd: number, buffer: ArrayBufferView, offset: number | RangeOptions = 0, length?: number, position?: number | null): number {
  const desc = descriptor(fd, "read");
  if (typeof offset === "object") ({ offset = 0, length, position } = offset);
  const dest = range(buffer, offset, length);
  const { node } = desc;
  const at = start(desc, position);
  let count = dest.length;
  if (node.kind === "device") {
    if (node.name === "null") return 0;
    if (node.name === "random") {
      for (let i = 0; i < count; i += 65536) crypto.getRandomValues(dest.subarray(i, i + 65536));
    } else dest.fill(0);
  } else {
    if (node.kind !== "file") fail("EISDIR", "read");
    count = Math.min(count, Math.max(0, node.size - at));
    for (let i = 0; i < count;) {
      const offset = (at + i) % BLOCK;
      const n = Math.min(BLOCK - offset, count - i);
      dest.set(node.blocks[Math.floor((at + i) / BLOCK)].subarray(offset, offset + n), i);
      i += n;
    }
  }
  if (position == null || position === -1) desc.position += count;
  return count;
}

function writeBytes(desc: Descriptor, data: Uint8Array, position?: number | null, path?: string): number {
  const { node } = desc;
  if (node.kind === "device") {
    if (node.name === "full" || node.name === "random") fail("EPERM", path ? "writeAll" : "write", path);
    return data.length;
  }
  if (node.kind !== "file") fail("EISDIR", "write", path);
  if (node.readonly) fail("EPERM", "write", path);
  const at = desc.append ? node.size : start(desc, position);
  if (!data.length) return 0;
  if (at + data.length > node.size) resize(node, at + data.length, "write");
  for (let i = 0; i < data.length;) {
    const offset = (at + i) % BLOCK;
    const n = Math.min(BLOCK - offset, data.length - i);
    node.blocks[Math.floor((at + i) / BLOCK)].set(data.subarray(i, i + n), offset);
    i += n;
  }
  if (position == null || position === -1) desc.position = at + data.length;
  return data.length;
}

function dataBytes(data: Data, enc?: string): Uint8Array {
  if (typeof data !== "string") return range(data);
  if (Buffer.byteLength(data, enc) > MAX_BYTES) fail("ENOSPC", "write");
  return Buffer.from(data, enc);
}
export function writeSync(fd: number, data: Data, offset?: number | null | RangeOptions, length?: number | string, position?: number | null): number {
  const desc = descriptor(fd, "write");
  if (offset && typeof offset === "object") ({ offset, length, position } = offset);
  if (typeof data === "string") return writeBytes(desc, dataBytes(data, typeof length === "string" ? length : undefined), offset);
  return writeBytes(desc, range(data, offset ?? 0, typeof length === "number" ? length : undefined), position);
}

export function readFileSync(path: Path | number, options?: Encoding): Buffer | string {
  const desc = typeof path === "number" ? descriptor(path, "readAll") : openFile(path, typeof options === "object" ? options?.flag ?? "r" : "r", "readAll");
  const { node } = desc;
  if (node.kind === "dir") fail("EISDIR", "readAll", typeof path === "number" ? undefined : pathString(path));
  // workerd's readAll reads the entire file, even for an open descriptor.
  const result = node.kind === "file" ? Buffer.concat(node.blocks, node.size) : Buffer.alloc(0);
  const enc = encoding(options);
  return enc ? result.toString(enc) : result;
}
export function writeFileSync(path: Path | number, data: Data, options?: Encoding): number {
  const flag = typeof options === "object" ? options?.flag ?? "w" : "w";
  const source = dataBytes(data, encoding(options));
  const desc = typeof path === "number" ? descriptor(path, "writeAll") : openFile(path, flag, "writeAll");
  return writeBytes(desc, source, null, typeof path === "number" ? undefined : pathString(path));
}
export function appendFileSync(path: Path | number, data: Data, options?: Encoding): number {
  return writeFileSync(path, data, { encoding: encoding(options), flag: typeof options === "object" ? options?.flag ?? "a" : "a" });
}
export function copyFileSync(from: Path, to: Path, flags = 0): void {
  const src = lookup(from, "copyfile");
  if (src.kind !== "file") fail("EISDIR", "copyfile", pathString(from));
  if (flags & constants.COPYFILE_EXCL && existsSync(to)) fail("EEXIST", "copyfile", pathString(to));
  if (locate(to, "copyfile").node === src) return;
  const dest = openFile(to, "w", "copyfile");
  for (const block of src.blocks) writeBytes(dest, block);
}

function vector(fd: number, buffers: ArrayBufferView[], position: number | null, write: boolean): number {
  let total = 0;
  for (const buffer of buffers) {
    const at = position == null || position === -1 ? null : position + total;
    const count = write ? writeSync(fd, buffer, 0, buffer.byteLength, at) : readSync(fd, buffer, 0, buffer.byteLength, at);
    total += count;
    if (count < buffer.byteLength) break;
  }
  return total;
}
export const readvSync = (fd: number, buffers: ArrayBufferView[], position: number | null = null) => vector(fd, buffers, position, false);
export const writevSync = (fd: number, buffers: ArrayBufferView[], position: number | null = null) => vector(fd, buffers, position, true);

export interface StreamOptions extends Options {
  fd?: number;
  flags?: Flags;
  start?: number;
  end?: number;
  autoClose?: boolean;
  emitClose?: boolean;
  highWaterMark?: number;
}
function streamError(error: unknown): Error { return error instanceof Error ? error : new Error(String(error)); }
export class ReadStream extends Readable {
  path: Path;
  fd: number;
  bytesRead = 0;
  pending = true;
  #options: StreamOptions;
  constructor(path: Path, options: StreamOptions = {}) {
    super({ highWaterMark: options.highWaterMark ?? 65536, encoding: options.encoding ?? undefined, signal: options.signal, emitClose: options.emitClose });
    this.path = path;
    this.fd = options.fd ?? -1;
    this.#options = options;
  }
  _construct(done: Done): void {
    try {
      if (this.#options.fd === undefined) {
        this.fd = openSync(this.path, this.#options.flags ?? "r");
        this.emit("open", this.fd);
      }
      this.pending = false;
      this.emit("ready");
    } catch (e) { done(streamError(e)); return; }
    done();
  }
  _read(size: number): void {
    try {
      const { start, end } = this.#options;
      const at = (start ?? 0) + this.bytesRead;
      const length = Math.min(size || 1, 65536, end === undefined ? Infinity : end - at + 1);
      if (length <= 0) { this.push(null); return; }
      const buf = Buffer.alloc(length);
      const n = readSync(this.fd, buf, 0, length, start === undefined ? null : at);
      this.bytesRead += n;
      this.push(n ? buf.subarray(0, n) : null);
    } catch (e) { this.destroy(e); }
  }
  _destroy(error: Error | null, done: Done): void {
    if (this.#options.autoClose !== false) closeSync(this.fd);
    done(error);
  }
  close(callback?: Done): void {
    if (callback) this.once("close", callback);
    this.destroy();
  }
}
export class WriteStream extends Writable {
  path: Path;
  fd: number;
  bytesWritten = 0;
  pending = true;
  #options: StreamOptions;
  constructor(path: Path, options: StreamOptions = {}) {
    super({ defaultEncoding: options.encoding ?? undefined, highWaterMark: options.highWaterMark, signal: options.signal, emitClose: options.emitClose });
    this.path = path;
    this.fd = options.fd ?? -1;
    this.#options = options;
  }
  _construct(done: Done): void {
    try {
      if (this.#options.fd === undefined) {
        this.fd = openSync(this.path, this.#options.flags ?? "w");
        this.emit("open", this.fd);
      }
      this.pending = false;
      this.emit("ready");
    } catch (e) { done(streamError(e)); return; }
    done();
  }
  _write(chunk: Uint8Array, _encoding: string, done: Done): void {
    try {
      const start = this.#options.start;
      this.bytesWritten += writeSync(this.fd, chunk, 0, chunk.length, start === undefined ? null : start + this.bytesWritten);
    } catch (e) { done(streamError(e)); return; }
    done();
  }
  _destroy(error: Error | null, done: Done): void {
    if (this.#options.autoClose !== false) closeSync(this.fd);
    done(error);
  }
  close(callback?: Done): void {
    if (callback) this.once("close", callback);
    this.end();
  }
}
export const createReadStream = (path: Path, options?: string | StreamOptions) =>
  new ReadStream(path, typeof options === "string" ? { encoding: options } : options);
export const createWriteStream = (path: Path, options?: string | StreamOptions) =>
  new WriteStream(path, typeof options === "string" ? { encoding: options } : options);

export class FileHandle {
  #fd: number;
  constructor(fd: number) { this.#fd = fd; }
  get fd(): number { return this.#fd; }
  async close() { closeSync(this.#fd); this.#fd = -1; }
  async [Symbol.asyncDispose]() { await this.close(); }
  async stat(options?: Options) { return fstatSync(this.fd, options); }
  async sync() { fsyncSync(this.fd); }
  async chmod() { fchmodSync(this.fd); }
  async chown() { fchownSync(this.fd); }
  async utimes() { futimesSync(this.fd); }
  async datasync() { fdatasyncSync(this.fd); }
  async truncate(length?: number) { ftruncateSync(this.fd, length); }
  async readFile(options?: Encoding) { return readFileSync(this.fd, options); }
  async writeFile(data: Data, options?: Encoding) { writeFileSync(this.fd, data, options); }
  async appendFile(data: Data, options?: Encoding) { appendFileSync(this.fd, data, options); }
  async read(arg: ArrayBufferView | (RangeOptions & { buffer?: ArrayBufferView }) = {}, offset?: number | RangeOptions, length?: number, position?: number | null) {
    const buffer = ArrayBuffer.isView(arg) ? arg : arg.buffer ?? Buffer.alloc(16384);
    const bytesRead = readSync(this.fd, buffer, ArrayBuffer.isView(arg) ? offset : arg, length, position);
    return { bytesRead, buffer };
  }
  async write(buffer: Data, offset?: number | null | RangeOptions, length?: number | string, position?: number | null) {
    return { bytesWritten: writeSync(this.fd, buffer, offset, length, position), buffer };
  }
  async readv(buffers: ArrayBufferView[], position?: number) { return { bytesRead: readvSync(this.fd, buffers, position), buffers }; }
  async writev(buffers: ArrayBufferView[], position?: number) { return { bytesWritten: writevSync(this.fd, buffers, position), buffers }; }
  createReadStream(options?: StreamOptions) { return new ReadStream("", { ...options, fd: this.fd }); }
  createWriteStream(options?: StreamOptions) { return new WriteStream("", { ...options, fd: this.fd }); }
  readableWebStream(options?: StreamOptions) { return readableToWeb(this.createReadStream({ autoClose: false, ...options })); }
}

// A directory handle iterates the same snapshot as readdir({ withFileTypes: true }).
export class Dir {
  path: string;
  #items: Dirent[] | null;
  #index = 0;
  constructor(path: Path, options?: Options) {
    this.path = pathString(path);
    this.#items = readdirSync(path, { ...options, withFileTypes: true }).filter(item => item instanceof Dirent);
  }
  readSync(): Dirent | null {
    if (!this.#items) throw coded("ERR_DIR_CLOSED", "Directory handle was closed");
    return this.#items[this.#index++] ?? null;
  }
  read(done?: (error: unknown, item?: Dirent | null) => void) {
    const work = Promise.resolve().then(() => this.readSync());
    if (!done) return work;
    work.then(item => done(null, item), done);
  }
  closeSync(): void {
    if (!this.#items) throw coded("ERR_DIR_CLOSED", "Directory handle was closed");
    this.#items = null;
  }
  close(done?: Done) {
    const work = Promise.resolve().then(() => this.closeSync());
    if (!done) return work;
    work.then(() => done(null), done);
  }
  [Symbol.asyncIterator]() { return this.entries(); }
  async *entries() {
    try {
      for (let item = this.readSync(); item; item = this.readSync()) yield item;
    } finally { this.closeSync(); }
  }
}
export const opendirSync = (path: Path, options?: Options) => new Dir(path, options);
export function mkdtempDisposableSync(prefix: Path, options?: Encoding) {
  const path = mkdtempSync(prefix, options);
  const remove = () => rmSync(path, { recursive: true, force: true });
  return { path, remove, [Symbol.dispose]: remove };
}
export function statfsSync(_path: Path, options?: Options) {
  const zero = options?.bigint ? 0n : 0;
  return { type: zero, bsize: zero, blocks: zero, bfree: zero, bavail: zero, files: zero, ffree: zero };
}
export function cpSync(from: Path, to: Path, options?: Options & { errorOnExist?: boolean }) {
  const src = locate(from, "cp", false);
  const dest = locate(to, "cp", false);
  if (!src.node) fail("ENOENT", "cp", src.path);
  if (src.path === "/" || dest.path === src.path || dest.path.startsWith(src.path + "/")) fail("EINVAL", "cp", dest.path);
  const queue = [{ source: src.path, target: dest.path, node: src.node }];
  for (const { source, target, node } of queue) {
    if (node.kind === "dir") {
      if (!options?.recursive) fail("EISDIR", "cp", source);
      mkdirSync(target, { recursive: true });
      for (const [name, child] of node.children) queue.push({ source: source + "/" + name, target: target + "/" + name, node: child });
    } else {
      if (options?.force === false && existsSync(target)) {
        if (options.errorOnExist) fail("EEXIST", "cp", target);
        continue;
      }
      if (node.kind === "link") symlinkSync(node.target, target);
      else copyFileSync(source, target);
    }
  }
}

// workerd checks existence but keeps fixed modes, owners and timestamps.
export function chmodSync(path: Path): void { lookup(path, "chmod"); }
export function chownSync(path: Path): void { lookup(path, "chown"); }
export function utimesSync(path: Path): void { lookup(path, "utimes"); }
export function lchmodSync(path: Path): void { lookup(path, "lchmod", false); }
export function lchownSync(path: Path): void { lookup(path, "lchown", false); }
export function lutimesSync(path: Path): void { lookup(path, "lutimes", false); }
export function fchmodSync(fd: number): void { descriptor(fd, "fchmod"); }
export function fchownSync(fd: number): void { descriptor(fd, "fchown"); }
export function futimesSync(fd: number): void { descriptor(fd, "futimes"); }
export function watch(): never {
  throw coded("ERR_UNSUPPORTED_OPERATION", "The requested operation is unsupported");
}
