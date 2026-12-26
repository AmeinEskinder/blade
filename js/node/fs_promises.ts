// Promise operations share the same tree and descriptor table as node:fs.
import * as fs from "node:internal/fs";
import type { Data, Encoding, FileHandle, Flags, Path } from "node:internal/fs";

export const constants = fs.constants;
export { FileHandle } from "node:internal/fs";

function operation<A extends unknown[], R>(fn: (...args: A) => R) {
  return async (...args: A): Promise<R> => fn(...args);
}

export async function* glob(...args: Parameters<typeof fs.globSync>) { yield* fs.globSync(...args); }
export const watch = fs.watch;
export const link = operation(fs.linkSync);
export const chmod = operation(fs.chmodSync);
export const chown = operation(fs.chownSync);
export const utimes = operation(fs.utimesSync);
export const lchmod = operation(fs.lchmodSync);
export const lchown = operation(fs.lchownSync);
export const lutimes = operation(fs.lutimesSync);
export const cp = operation(fs.cpSync);
export const opendir = operation(fs.opendirSync);
export const statfs = operation(fs.statfsSync);
export async function mkdtempDisposable(prefix: Path, options?: Encoding) {
  const dir = fs.mkdtempDisposableSync(prefix, options);
  const remove = async () => dir.remove();
  return { path: dir.path, remove, [Symbol.asyncDispose]: remove };
}
export const access = operation(fs.accessSync);
export const copyFile = operation(fs.copyFileSync);
export const lstat = operation(fs.lstatSync);
export const mkdir = operation(fs.mkdirSync);
export const mkdtemp = operation(fs.mkdtempSync);
export const readdir = operation(fs.readdirSync);
export const readlink = operation(fs.readlinkSync);
export const realpath = operation(fs.realpathSync);
export const rename = operation(fs.renameSync);
export const rm = operation(fs.rmSync);
export const rmdir = operation(fs.rmdirSync);
export const stat = operation(fs.statSync);
export const symlink = operation(fs.symlinkSync);
export const truncate = operation(fs.truncateSync);
export const unlink = operation(fs.unlinkSync);

const target = (path: Path | FileHandle) => path instanceof fs.FileHandle ? path.fd : path;
export async function open(path: Path, flags?: Flags) { return new fs.FileHandle(fs.openSync(path, flags)); }
export async function readFile(path: Path | FileHandle, options?: Encoding) {
  return fs.readFileSync(target(path), options);
}
export async function writeFile(path: Path | FileHandle, data: Data, options?: Encoding) {
  fs.writeFileSync(target(path), data, options);
}
export async function appendFile(path: Path | FileHandle, data: Data, options?: Encoding) {
  fs.appendFileSync(target(path), data, options);
}

export default {
  link, chmod, chown, utimes, lchmod, lchown, lutimes, watch, glob,
  FileHandle: fs.FileHandle, constants, cp, opendir, statfs, mkdtempDisposable, access, appendFile, copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink,
  realpath, rename, rm, rmdir, stat, symlink, truncate, unlink, writeFile,
};
