// One implementation of `node:path` for both separators, after Node's own. `path.ts` and
// `path/posix` share it; its names are internal, so a program never sees this module.
export interface ParsedPath {
  root: string;
  dir: string;
  base: string;
  ext: string;
  name: string;
}

export interface PathImpl {
  sep: string;
  delimiter: string;
  normalize: (path: string) => string;
  join: (...paths: string[]) => string;
  resolve: (...paths: string[]) => string;
  isAbsolute: (path: string) => boolean;
  relative: (from: string, to: string) => string;
  dirname: (path: string) => string;
  basename: (path: string, suffix?: string) => string;
  extname: (path: string) => string;
  format: (obj: Partial<ParsedPath> & { dir?: string; base?: string }) => string;
  parse: (path: string) => ParsedPath;
  toNamespacedPath: (path: string) => string;
}

const _validate = (value: unknown, name: string): string => {
  if (typeof value !== "string") {
    const e = new TypeError("Path must be a string. Received " + String(value)) as Error & { code?: string };
    e.code = "ERR_INVALID_ARG_TYPE";
    throw e;
  }
  return value;
};

const _normalizeParts = (parts: string[], allowAboveRoot: boolean): string[] => {
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (allowAboveRoot) out.push("..");
      continue;
    }
    out.push(part);
  }
  return out;
};

export const makePath = (sep: string, delimiter: string, isWin32: boolean): PathImpl => {
  const other = sep === "/" ? "\\" : "/";
  // A drive or UNC root, and where it ends; `null` for a plain relative path.
  const _splitRoot = (path: string): string | null => {
    if (isWin32 && path.startsWith(sep + sep)) {
      const parts = path.slice(2).split(/[/\\]/);
      if (parts[0] !== "" && parts[0] !== "." && parts[0] !== ".." && parts[1] !== undefined && parts[1] !== "") {
        return sep + sep + parts[0] + sep + parts[1] + sep;
      }
      return sep;
    }
    if (isWin32) {
      if (/^[a-zA-Z]:[/\\]/.test(path)) return path.slice(0, 3).replace(/[/\\]/, "\\");
      if (/^[a-zA-Z]:$/.test(path)) return path + "\\";
    }
    if (path.startsWith(sep)) return sep;
    return null;
  };

  const _split = (path: string): string[] => path.split(sep === "/" ? "/" : /[/\\]/);

  const normalize = (path: string): string => {
    path = _validate(path, "path");
    if (path === "") return ".";
    const root = _splitRoot(path);
    const rest = root === null ? path : path.slice(root.length);
    const trailing = rest.endsWith(sep) || (isWin32 && /[/\\]$/.test(path));
    const parts = _normalizeParts(_split(rest), root === null);
    let out = (root ?? "") + parts.join(sep);
    if (out === "") out = root ?? ".";
    if (trailing && out !== "" && !out.endsWith(sep) && out !== (root ?? "")) out += sep;
    if (isWin32) out = out.replace(/\//g, "\\");
    return out;
  };

  const join = (...paths: string[]): string => {
    if (paths.length === 0) return ".";
    return normalize(paths.map((p) => _validate(p, "path")).join(sep));
  };

  const resolve = (...paths: string[]): string => {
    let resolved = "";
    let absolute = false;
    for (let i = paths.length - 1; i >= -1 && !absolute; i--) {
      const path = i >= 0 ? _validate(paths[i], "path") : "/";
      if (path === "") continue;
      resolved = resolved === "" ? path : path + sep + resolved;
      absolute = _splitRoot(path) !== null;
    }
    const root = _splitRoot(resolved);
    const rest = root === null ? resolved : resolved.slice(root.length);
    const parts = _normalizeParts(_split(rest), root === null);
    const out = (root ?? "") + parts.join(sep);
    return isWin32 ? (out === "" ? "." : out.replace(/\//g, "\\")) : out === "" ? "." : out;
  };

  const isAbsolute = (path: string): boolean => {
    path = _validate(path, "path");
    return _splitRoot(path) !== null;
  };

  const relative = (from: string, to: string): string => {
    from = resolve(from);
    to = resolve(to);
    if (from === to) return "";
    const fromParts = _split(from.slice(_splitRoot(from)?.length ?? 0)).filter((p) => p !== "");
    const toParts = _split(to.slice(_splitRoot(to)?.length ?? 0)).filter((p) => p !== "");
    let same = 0;
    while (same < fromParts.length && same < toParts.length && fromParts[same] === toParts[same]) same++;
    const up = fromParts.length - same;
    const down = toParts.slice(same);
    if (up === 0 && down.length === 0) return "";
    return [...Array<string>(up).fill(".."), ...down].join(sep);
  };

  const dirname = (path: string): string => {
    path = _validate(path, "path");
    if (path === "") return ".";
    const root = _splitRoot(path);
    let rest = root === null ? path : path.slice(root.length);
    while (rest.length > 1 && rest.endsWith(sep)) rest = rest.slice(0, -1);
    const at = rest.lastIndexOf(sep);
    if (at < 0) return root ?? ".";
    if (at === 0) return (root ?? "") + sep;
    return (root ?? "") + rest.slice(0, at);
  };

  const basename = (path: string, suffix?: string): string => {
    path = _validate(path, "path");
    if (suffix !== undefined && typeof suffix !== "string") {
      const e = new TypeError("Suffix must be a string") as Error & { code?: string };
      e.code = "ERR_INVALID_ARG_TYPE";
      throw e;
    }
    const root = _splitRoot(path);
    let rest = root === null ? path : path.slice(root.length);
    while (rest.length > 1 && rest.endsWith(sep)) rest = rest.slice(0, -1);
    const at = rest.lastIndexOf(sep);
    let base = at < 0 ? rest : rest.slice(at + 1);
    if (suffix !== undefined && suffix !== "" && base.endsWith(suffix)) base = base.slice(0, base.length - suffix.length);
    return base;
  };

  const extname = (path: string): string => {
    path = _validate(path, "path");
    const base = basename(path);
    if (base === "" || base === "." || base === ".." || base.startsWith(".") && base.indexOf(".", 1) < 0 && !base.includes(sep)) {
      if (base.startsWith(".")) {
        const dot = base.indexOf(".", 1);
        return dot < 0 ? "" : base.slice(dot);
      }
      return "";
    }
    const dot = base.lastIndexOf(".");
    return dot <= 0 ? "" : base.slice(dot);
  };

  const format = (obj: Partial<ParsedPath> & { dir?: string; base?: string }): string => {
    if (obj === null || typeof obj !== "object") {
      const e = new TypeError("Path must be an object") as Error & { code?: string };
      e.code = "ERR_INVALID_ARG_TYPE";
      throw e;
    }
    const dir = obj.dir ?? obj.root ?? "";
    const base = obj.base ?? ((obj.name ?? "") + (obj.ext ?? ""));
    if (dir === "") return base;
    if (base === "") return dir;
    return dir.endsWith(sep) ? dir + base : dir + sep + base;
  };

  const parse = (path: string): ParsedPath => {
    path = _validate(path, "path");
    const root = _splitRoot(path) ?? "";
    const rest = path.slice(root.length);
    const trailing = rest.endsWith(sep) && rest.length > 1;
    const trimmed = trailing ? rest.slice(0, -1) : rest;
    const at = trimmed.lastIndexOf(sep);
    const dir = at < 0 ? (root === "" ? "" : trimmed === "" ? root : root.slice(0, -1)) : root + trimmed.slice(0, at);
    const base = at < 0 ? trimmed : trimmed.slice(at + 1);
    const ext = extname(base);
    return { root, dir, base, ext, name: ext === "" ? base : base.slice(0, base.length - ext.length) };
  };

  const toNamespacedPath = (path: string): string => {
    path = _validate(path, "path");
    if (!isWin32) return path;
    if (path.startsWith("\\\\")) return path;
    if (/^[a-zA-Z]:[/\\]/.test(path)) return "\\\\?\\" + path.replace(/\//g, "\\");
    return path;
  };

  // `normalize` keeps a lone UNC root whole.
  void other;
  return { sep, delimiter, normalize, join, resolve, isAbsolute, relative, dirname, basename, extname, format, parse, toNamespacedPath };
};

export default { makePath };
