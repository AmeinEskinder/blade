// Callbacks run on the next tick, including for errors. Don't catch exceptions
// thrown by a user's callback and call it a second time.
import * as fs from "node:internal/fs";
import { invalidArgType } from "node:internal/errors";
import { nextTick } from "node:internal/next_tick";
import fsp from "node:fs/promises";

export const promises = { ...fsp };
export const {
  constants, Dir, Dirent, Stats, ReadStream, WriteStream, createReadStream, createWriteStream,
  linkSync, chmodSync, chownSync, utimesSync, lchmodSync, lchownSync, lutimesSync, fchmodSync, fchownSync, futimesSync,
  accessSync, appendFileSync, closeSync, copyFileSync, cpSync, existsSync, fdatasyncSync, fstatSync, fsyncSync, ftruncateSync, globSync,
  lstatSync, mkdirSync, mkdtempSync, mkdtempDisposableSync, opendirSync, openSync, readSync, readFileSync, readdirSync, readlinkSync, readvSync, realpathSync,
  renameSync, rmSync, rmdirSync, statSync, statfsSync, symlinkSync, truncateSync, unlinkSync, writeSync, writeFileSync, writevSync,
} = fs;
export const { F_OK, R_OK, W_OK, X_OK } = constants;
export const FileReadStream = ReadStream;
export const FileWriteStream = WriteStream;

function callback(fn: (...args: never[]) => unknown, transfer = false) {
  return (...args: unknown[]): void => {
    const done = args.pop();
    if (typeof done !== "function") throw invalidArgType("callback", "Function", done);
    nextTick(() => {
      let value;
      try { value = Reflect.apply(fn, undefined, args); }
      catch (error) { done(error); return; }
      if (transfer) done(null, value, args[1]);
      else done(null, value);
    });
  };
}
export function exists(path: fs.Path, done: (found: boolean) => void): void {
  nextTick(() => done(existsSync(path)));
}
export const watch = fs.watch;
export const watchFile = watch;
export const unwatchFile = watch;
export async function openAsBlob(path: fs.Path, options?: { type?: string }) {
  return new Blob([readFileSync(path)], options);
}
export const glob = callback(globSync);
export const link = callback(linkSync);
export const chmod = callback(chmodSync);
export const chown = callback(chownSync);
export const utimes = callback(utimesSync);
export const lchmod = callback(lchmodSync);
export const lchown = callback(lchownSync);
export const lutimes = callback(lutimesSync);
export const fchmod = callback(fchmodSync);
export const fchown = callback(fchownSync);
export const futimes = callback(futimesSync);
export const cp = callback(cpSync);
export const opendir = callback(opendirSync);
export const statfs = callback(statfsSync);
export const access = callback(accessSync);
export const appendFile = callback(appendFileSync);
export const close = callback(closeSync);
export const copyFile = callback(copyFileSync);
export const fdatasync = callback(fdatasyncSync);
export const fstat = callback(fstatSync);
export const fsync = callback(fsyncSync);
export const ftruncate = callback(ftruncateSync);
export const lstat = callback(lstatSync);
export const mkdir = callback(mkdirSync);
export const mkdtemp = callback(mkdtempSync);
export const open = callback(openSync);
export const read = callback(readSync, true);
export const readFile = callback(readFileSync);
export const readdir = callback(readdirSync);
export const readlink = callback(readlinkSync);
export const readv = callback(readvSync, true);
export const realpath = Object.assign(callback(realpathSync), { native: callback(realpathSync) });
export const rename = callback(renameSync);
export const rm = callback(rmSync);
export const rmdir = callback(rmdirSync);
export const stat = callback(statSync);
export const symlink = callback(symlinkSync);
export const truncate = callback(truncateSync);
export const unlink = callback(unlinkSync);
export const write = callback(writeSync, true);
export const writeFile = callback(writeFileSync);
export const writev = callback(writevSync, true);

export default {
  constants, F_OK, R_OK, W_OK, X_OK, promises, Dir, Dirent, Stats, ReadStream, WriteStream, FileReadStream, FileWriteStream,
  link, chmod, chown, utimes, lchmod, lchown, lutimes, fchmod, fchown, futimes, watch, watchFile, unwatchFile, openAsBlob,
  createReadStream, createWriteStream, cp, opendir, statfs, access, appendFile, close, copyFile, exists, fdatasync, fstat, fsync, ftruncate, glob,
  lstat, mkdir, mkdtemp, open, read, readFile, readdir, readlink, readv, realpath, rename, rm, rmdir, stat, symlink,
  truncate, unlink, write, writeFile, writev,
  linkSync, chmodSync, chownSync, utimesSync, lchmodSync, lchownSync, lutimesSync, fchmodSync, fchownSync, futimesSync,
  accessSync, appendFileSync, closeSync, copyFileSync, cpSync, existsSync, fdatasyncSync, fstatSync, fsyncSync, ftruncateSync, globSync,
  lstatSync, mkdirSync, mkdtempSync, mkdtempDisposableSync, opendirSync, openSync, readSync, readFileSync, readdirSync, readlinkSync, readvSync, realpathSync,
  renameSync, rmSync, rmdirSync, statSync, statfsSync, symlinkSync, truncateSync, unlinkSync, writeSync, writeFileSync, writevSync,
};
