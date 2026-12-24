// `node:url`, after Node's own: the WHATWG globals plus the legacy `parse`/`format`/`resolve`
// and the file URL helpers. Host names with non-ASCII labels encode to punycode, like Node's.
import { Buffer } from "node:buffer";
import { toASCII, toUnicode } from "node:punycode";
import { parse as _parseQuery, stringify as _stringifyQuery } from "node:querystring";
import { invalidArgType, missingArgs } from "node:internal/errors";

const _URL = URL;
const _URLSearchParams = URLSearchParams;
export { _URL as URL, _URLSearchParams as URLSearchParams };

export const domainToASCII = (...args: unknown[]): string => {
  if (args.length < 1) throw missingArgs("domain");
  return toASCII(String(args[0]));
};

export const domainToUnicode = (...args: unknown[]): string => {
  if (args.length < 1) throw missingArgs("domain");
  return toUnicode(String(args[0]));
};

const _isFileUrl = (url: unknown): url is URL => url instanceof URL && url.protocol === "file:";

export const fileURLToPath = (path: string | URL): string => {
  if (typeof path === "string") {
    try {
      path = new URL(path);
    } catch {
      throw new TypeError("Invalid URL string.");
    }
  }
  if (!_isFileUrl(path)) {
    const e = new TypeError("The URL must be of scheme file") as Error & { code?: string };
    e.code = "ERR_INVALID_URL_SCHEME";
    throw e;
  }
  if (path.host !== "" && path.host !== "localhost") {
    const e = new TypeError("File URL host must be empty or localhost") as Error & { code?: string };
    e.code = "ERR_INVALID_FILE_URL_HOST";
    throw e;
  }
  return decodeURIComponent(path.pathname);
};

export const fileURLToPathBuffer = (path: string | URL): Uint8Array => Buffer.from(fileURLToPath(path));

export const pathToFileURL = (path: string | URL): URL => {
  if (typeof path !== "string") throw invalidArgType("path", "of type string", path);
  let resolved = path.replace(/\\/g, "/");
  if (!resolved.startsWith("/")) resolved = "/" + resolved;
  const url = new URL("file://" + resolved);
  url.pathname = resolved.split("/").map((part) => encodeURIComponent(decodeURIComponent(part))).join("/");
  return url;
};

export const toPathIfFileURL = (path: string | URL): string | URL => {
  if (path instanceof URL && path.protocol === "file:") {
    try {
      return fileURLToPath(path);
    } catch {
      return path;
    }
  }
  return path;
};

export const urlToHttpOptions = (url: URL): Record<string, unknown> => {
  if (!(url instanceof URL)) throw invalidArgType("url", "an instance of URL", url);
  const options: Record<string, unknown> = {
    protocol: url.protocol,
    hostname: url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname,
    hash: url.hash,
    search: url.search,
    pathname: url.pathname,
    path: url.pathname + url.search,
    href: url.href,
  };
  if (url.port !== "") options.port = Number(url.port);
  if (url.username !== "" || url.password !== "") {
    options.auth = url.password === "" ? url.username : url.username + ":" + url.password;
  }
  return options;
};

// ---------------------------------------------------------------------------
// The legacy API
// ---------------------------------------------------------------------------

export interface LegacyUrl {
  protocol: string | null;
  slashes: boolean | null;
  auth: string | null;
  host: string | null;
  port: string | null;
  hostname: string | null;
  hash: string | null;
  search: string | null;
  query: string | null | Record<string, string | string[]>;
  pathname: string | null;
  path: string | null;
  href: string;
}

const _parseAuth = (rest: string): { auth: string | null; host: string } => {
  const at = rest.lastIndexOf("@");
  if (at < 0) return { auth: null, host: rest };
  return { auth: rest.slice(0, at), host: rest.slice(at + 1) };
};

const _parseHost = (host: string): { hostname: string; port: string | null } => {
  if (host.startsWith("[")) {
    const close = host.indexOf("]");
    if (close >= 0) {
      const rest = host.slice(close + 1);
      return { hostname: host.slice(0, close + 1), port: rest.startsWith(":") ? rest.slice(1) : null };
    }
    return { hostname: host, port: null };
  }
  const colon = host.lastIndexOf(":");
  if (colon >= 0 && /^[0-9]*$/.test(host.slice(colon + 1))) {
    return { hostname: host.slice(0, colon), port: host.slice(colon + 1) === "" ? null : host.slice(colon + 1) };
  }
  return { hostname: host, port: null };
};

export const parse = (url: string, parseQueryString = false, slashesDenoteHost = false): LegacyUrl => {
  if (typeof url !== "string") throw invalidArgType("url", "of type string", url);
  const out: LegacyUrl = {
    protocol: null, slashes: null, auth: null, host: null, port: null, hostname: null,
    hash: null, search: null, query: null, pathname: null, path: null, href: url,
  };
  let rest = url;
  const hashAt = rest.indexOf("#");
  if (hashAt >= 0) {
    out.hash = rest.slice(hashAt);
    rest = rest.slice(0, hashAt);
  }
  const queryAt = rest.indexOf("?");
  if (queryAt >= 0) {
    out.search = rest.slice(queryAt);
    const query = rest.slice(queryAt + 1);
    out.query = parseQueryString ? _parseQuery(query) : query;
    rest = rest.slice(0, queryAt);
  } else if (parseQueryString) {
    out.query = {};
  }
  const protocolAt = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.exec(rest);
  if (protocolAt !== null) {
    out.protocol = protocolAt[0].toLowerCase();
    rest = rest.slice(protocolAt[0].length);
  }
  if (rest.startsWith("//") && (slashesDenoteHost || out.protocol !== null)) {
    out.slashes = true;
    rest = rest.slice(2);
    const end = rest.search(/[/?]/);
    const authority = end < 0 ? rest : rest.slice(0, end);
    rest = end < 0 ? "" : rest.slice(end);
    const { auth, host } = _parseAuth(authority);
    out.auth = auth;
    if (host !== "") {
      const { hostname, port } = _parseHost(host);
      out.hostname = /[^\u0000-\u007f]/.test(hostname) ? toASCII(hostname) : hostname.toLowerCase();
      out.port = port;
      out.host = port === null ? out.hostname : out.hostname + ":" + port;
    } else {
      out.host = "";
      out.hostname = "";
    }
  }
  out.pathname = rest === "" ? null : rest;
  if (out.pathname !== null && out.host !== null && !out.pathname.startsWith("/")) out.pathname = "/" + out.pathname;
  if (out.pathname === null && out.host !== null) out.pathname = "/";
  if (out.pathname !== null || out.search !== null) {
    out.path = (out.pathname ?? "") + (out.search ?? "");
  }
  out.href = format(out);
  return out;
};

export const format = (url: string | Partial<LegacyUrl> | URL): string => {
  if (typeof url === "string") return url;
  if (url instanceof URL) return url.href;
  const parts = url as Partial<LegacyUrl>;
  let out = parts.protocol ?? "";
  if (out !== "" && !out.endsWith(":")) out += ":";
  const slashes = parts.slashes === true || (parts.host !== undefined && parts.host !== null) || (parts.hostname ?? "") !== "";
  if (slashes) out += "//";
  if (parts.auth !== undefined && parts.auth !== null) out += parts.auth + "@";
  if (parts.host !== undefined && parts.host !== null) out += parts.host;
  else if (parts.hostname !== undefined && parts.hostname !== null) {
    out += parts.hostname;
    if (parts.port !== undefined && parts.port !== null) out += ":" + parts.port;
  }
  if (parts.pathname !== undefined && parts.pathname !== null) out += parts.pathname;
  if (parts.search !== undefined && parts.search !== null) out += parts.search;
  else if (parts.query !== undefined && parts.query !== null) {
    if (typeof parts.query === "string") out += parts.query === "" ? "" : "?" + parts.query;
    else {
      out += "?" + _stringifyQuery(parts.query as Record<string, string | string[]>);
    }
  }
  if (parts.hash !== undefined && parts.hash !== null) out += parts.hash;
  return out;
};

const _removeDotSegments = (path: string): string => {
  const trailing = path.endsWith("/..") || path === ".." || path.endsWith("/.") || path === ".";
  const parts = path.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") {
      if (part === "" && out.length === 0) out.push("");
      continue;
    }
    if (part === "..") {
      if (out.length > 1 || (out.length === 1 && out[0] !== "")) out.pop();
      continue;
    }
    out.push(part);
  }
  let merged = out.join("/");
  if (merged === "") merged = "/";
  if (trailing && !merged.endsWith("/")) merged += "/";
  return merged;
};

export const resolve = (from: string, to: string): string => {
  if (typeof from !== "string") throw invalidArgType("from", "of type string", from);
  if (typeof to !== "string") throw invalidArgType("to", "of type string", to);
  const base = parse(from, false, true);
  const relative = parse(to, false, true);
  if (relative.protocol !== null && relative.protocol !== base.protocol) return format(relative);
  const merged: Partial<LegacyUrl> = { ...(base as Partial<LegacyUrl>) };
  if (relative.protocol !== null) merged.protocol = relative.protocol;
  if (relative.host !== null) {
    merged.slashes = relative.slashes;
    merged.auth = relative.auth;
    merged.host = relative.host;
    merged.hostname = relative.hostname;
    merged.port = relative.port;
    merged.pathname = relative.pathname === null ? null : _removeDotSegments(relative.pathname);
    merged.search = relative.search;
    merged.query = relative.query;
  } else {
    if (relative.pathname === null || relative.pathname === "") {
      merged.pathname = base.pathname;
      merged.search = relative.search ?? base.search;
      merged.query = relative.query ?? base.query;
    } else if (relative.pathname.startsWith("/")) {
      merged.pathname = _removeDotSegments(relative.pathname);
      merged.search = relative.search;
      merged.query = relative.query;
    } else {
      const dir = base.pathname === null ? "" : base.pathname.slice(0, base.pathname.lastIndexOf("/") + 1);
      merged.pathname = _removeDotSegments(dir + relative.pathname);
      merged.search = relative.search;
      merged.query = relative.query;
    }
  }
  if (merged.pathname === "" && merged.host !== null) merged.pathname = "/";
  merged.hash = relative.hash;
  merged.path = (merged.pathname ?? "") + (merged.search ?? "");
  merged.href = format(merged);
  return merged.href;
};

export const resolveObject = (from: string | Partial<LegacyUrl>, to: string | Partial<LegacyUrl>): LegacyUrl => {
  const fromStr = typeof from === "string" ? from : format(from);
  const toStr = typeof to === "string" ? to : format(to);
  return parse(resolve(fromStr, toStr), false, true);
};

export class Url {
  declare protocol: string | null;
  declare slashes: boolean | null;
  declare auth: string | null;
  declare host: string | null;
  declare port: string | null;
  declare hostname: string | null;
  declare hash: string | null;
  declare search: string | null;
  declare query: string | null | Record<string, string | string[]>;
  declare pathname: string | null;
  declare path: string | null;
  declare href: string;
  constructor(url?: string, parseQueryString = false, slashesDenoteHost = false) {
    const parsed = parse(url ?? "", parseQueryString, slashesDenoteHost);
    this.protocol = parsed.protocol;
    this.slashes = parsed.slashes;
    this.auth = parsed.auth;
    this.host = parsed.host;
    this.port = parsed.port;
    this.hostname = parsed.hostname;
    this.hash = parsed.hash;
    this.search = parsed.search;
    this.query = parsed.query;
    this.pathname = parsed.pathname;
    this.path = parsed.path;
    this.href = parsed.href;
  }
  parse(url: string, parseQueryString = false, slashesDenoteHost = false): void {
    const parsed = parse(url, parseQueryString, slashesDenoteHost);
    this.protocol = parsed.protocol;
    this.slashes = parsed.slashes;
    this.auth = parsed.auth;
    this.host = parsed.host;
    this.port = parsed.port;
    this.hostname = parsed.hostname;
    this.hash = parsed.hash;
    this.search = parsed.search;
    this.query = parsed.query;
    this.pathname = parsed.pathname;
    this.path = parsed.path;
    this.href = parsed.href;
  }
  format(): string {
    return format(this);
  }
}

const _namespace = {
  URL, URLSearchParams, domainToASCII, domainToUnicode, fileURLToPath, fileURLToPathBuffer,
  pathToFileURL, toPathIfFileURL, urlToHttpOptions, format, parse, resolve, resolveObject, Url,
};

export default _namespace;
