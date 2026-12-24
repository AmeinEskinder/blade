// `node:path`, after Node's own: `posix` by default, `win32` beside it.
import { makePath } from "node:internal/path";
import { notImplemented } from "node:internal/errors";

export const posix = makePath("/", ":", false);
export const win32 = makePath("\\", ";", true);

export const {
  sep, delimiter, normalize, join, resolve, isAbsolute, relative, dirname, basename, extname,
  format, parse, toNamespacedPath,
} = posix;

export const matchesGlob = (_pattern: unknown, ..._paths: unknown[]): never => {
  throw notImplemented("path.matchesGlob");
};

const _default = {
  sep, delimiter, normalize, join, resolve, isAbsolute, relative, dirname, basename, extname,
  format, parse, posix, win32, toNamespacedPath, matchesGlob,
};

export default _default;
