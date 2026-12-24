// `node:path/posix`, after Node's own: the POSIX spelling of every path function.
import { makePath } from "node:internal/path";
import { notImplemented } from "node:internal/errors";

export const posix = makePath("/", ":", false);

export const win32 = makePath("\\", ";", true);

/// Glob matching stays a named refusal: workerd matches for real, which needs a real globber.
export const matchesGlob = (_pattern: unknown, ..._paths: unknown[]): never => {
  throw notImplemented("path.matchesGlob");
};

export const {
  sep, delimiter, normalize, join, resolve, isAbsolute, relative, dirname, basename, extname,
  format, parse, toNamespacedPath,
} = posix;

const _namespace = {
  sep, delimiter, normalize, join, resolve, isAbsolute, relative, dirname, basename, extname,
  format, parse, toNamespacedPath, posix, win32, matchesGlob,
};

export default _namespace;
