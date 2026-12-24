// Blob, File and FormData, and forms as bodies.

/// What a Blob or File holds: strings, bytes, or other blobs.
type BlobPart = string | ArrayBuffer | ArrayBufferView | Blob;
interface BlobOptions {
  type?: unknown;
}
interface FileOptions extends BlobOptions {
  lastModified?: unknown;
}
const _blobType = (type: unknown): string => {
  const s = String(type ?? "");
  return /[^\x20-\x7e]/.test(s) ? "" : s.toLowerCase();
};
const _clampLongLong = (v: unknown): number => {
  const n = Number(v);
  if (Number.isNaN(n) || n === 0) return 0;
  if (n <= -9007199254740991) return -9007199254740991;
  if (n >= 9007199254740991) return 9007199254740991;
  const f = Math.floor(n);
  const diff = n - f;
  if (diff < 0.5) return f;
  if (diff > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
};
const _blobBytes = new WeakMap<Blob, Uint8Array>();
const _blobTypes = new WeakMap<Blob, string>();
class Blob {
  declare [Symbol.toStringTag]: string;
  constructor(parts?: BlobPart[] | null, options?: BlobOptions) {
    _blobBytes.set(this, _join(Array.from(parts ?? [], (part) => {
      if (part instanceof Blob) return part._bytes;
      return part instanceof ArrayBuffer || ArrayBuffer.isView(part) ? _view(part) : _utf8(String(part));
    })));
    _blobTypes.set(this, _blobType(options?.type));
  }
  get _bytes(): Uint8Array { return _blobBytes.get(this) as Uint8Array; }
  set _bytes(bytes: Uint8Array) { _blobBytes.set(this, bytes); }
  get type(): string { return _blobTypes.get(this) as string; }
  get size(): number { return this._bytes.length; }
  slice(from?: number, to?: number, type?: string): Blob {
    const size = this._bytes.length;
    const relStart = from === undefined ? 0 : _clampLongLong(from);
    const relEnd = to === undefined ? size : _clampLongLong(to);
    const spanStart = relStart < 0 ? Math.max(size + relStart, 0) : Math.min(relStart, size);
    const spanEnd = relEnd < 0 ? Math.max(size + relEnd, 0) : Math.min(relEnd, size);
    const part = new Blob([], { type });
    // Nobody can write to either, so they may share the bytes.
    part._bytes = this._bytes.subarray(spanStart, Math.max(spanStart, spanEnd));
    return part;
  }
  stream(): ReadableStream { return ReadableStream.from(this.size > 0 ? [this._bytes.slice()] : []); }
  async bytes(): Promise<Uint8Array> { return this._bytes.slice(); }
  async arrayBuffer(): Promise<ArrayBuffer> { return this._bytes.slice().buffer; }
  async text(): Promise<string> { return new TextDecoder().decode(this._bytes); }
}
_setTag(Blob.prototype, "Blob");

const _fileNames = new WeakMap<File, string>();
const _fileLastModified = new WeakMap<File, number>();
class File extends Blob {
  constructor(parts?: BlobPart[] | null, name?: unknown, options?: FileOptions) {
    super(parts, options);
    _fileNames.set(this, String(name));
    const lm = Number(options?.lastModified ?? Date.now());
    _fileLastModified.set(this, Number.isNaN(lm) ? 0 : lm);
  }
  get name(): string { return _fileNames.get(this) as string; }
  get lastModified(): number { return _fileLastModified.get(this) as number; }
}
_setTag(File.prototype, "File");

/// One entry of a form: its name, and its value or file.
type FormEntry = [string, string | File];
const _formEntries = new WeakMap<FormData, FormEntry[]>();
class FormData {
  declare [Symbol.toStringTag]: string;
  constructor() { _formEntries.set(this, []); }
  _entry(name: unknown, value: unknown, filename?: unknown): FormEntry {
    const key = String(name);
    if (!(value instanceof Blob)) return [key, String(value)];
    if (value instanceof File && filename === undefined) return [key, value];
    return [key, new File([value], filename === undefined ? key : filename, { type: value.type })];
  }
  append(...entry: [unknown, unknown, unknown?]): void { (_formEntries.get(this) as FormEntry[]).push(this._entry(...entry)); }
  // Takes the place of the first entry of that name.
  set(...entry: [unknown, unknown, unknown?]): void {
    const made = this._entry(...entry);
    const list = _formEntries.get(this) as FormEntry[];
    const at = list.findIndex(([name]) => name === made[0]);
    if (at === -1) return void list.push(made);
    const next = list.filter(([name], i) => i <= at || name !== made[0]);
    next[at] = made;
    _formEntries.set(this, next);
  }
  delete(name: unknown): void {
    const key = String(name);
    _formEntries.set(this, (_formEntries.get(this) as FormEntry[]).filter((entry) => entry[0] !== key));
  }
  getAll(name: unknown): (string | File)[] {
    const key = String(name);
    return (_formEntries.get(this) as FormEntry[]).filter((entry) => entry[0] === key).map(([, value]) => value);
  }
  get(name: unknown): string | File | null { return this.getAll(name)[0] ?? null; }
  has(name: unknown): boolean { return this.getAll(name).length > 0; }
  forEach(visit: (value: string | File, name: string, form: FormData) => void, self?: unknown): void {
    for (const [name, value] of this) visit.call(self, value, name, this);
  }
  *entries(): Generator<FormEntry> { for (const [name, value] of _formEntries.get(this) as FormEntry[]) yield [name, value]; }
  *keys(): Generator<string> { for (const [name] of _formEntries.get(this) as FormEntry[]) yield name; }
  *values(): Generator<string | File> { for (const [, value] of _formEntries.get(this) as FormEntry[]) yield value; }
  [Symbol.iterator](): Generator<FormEntry> { return this.entries(); }
}
_setTag(FormData.prototype, "FormData");

// What a browser writes for the characters that would end a name.
const _escapes: Record<string, string> = { '"': "%22", "\r": "%0D", "\n": "%0A" };
const _escapeName = (name: string): string => name.replace(/["\r\n]/g, (c) => _escapes[c]);
const _unescapeName = (name: string): string => name.replace(/%(22|0D|0A)/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

// The form as a body, and its content type.
const _encodeForm = (form: FormData): [Uint8Array, string] => {
  const boundary = "----blade" + crypto.randomUUID();
  const pieces: Uint8Array[] = [];
  for (const [name, value] of form) {
    let head = "--" + boundary + '\r\nContent-Disposition: form-data; name="' + _escapeName(name) + '"';
    if (value instanceof File) {
      head += '; filename="' + _escapeName(value.name) + '"\r\nContent-Type: ' + (_escapeName(value.type) || "application/octet-stream");
    }
    pieces.push(_utf8(head + "\r\n\r\n"), value instanceof File ? value._bytes : _utf8(value), _utf8("\r\n"));
  }
  pieces.push(_utf8("--" + boundary + "--\r\n"));
  return [_join(pieces), "multipart/form-data; boundary=" + boundary];
};

const _indexOf = (bytes: Uint8Array, what: Uint8Array, from: number): number => {
  for (let at = from; (at = bytes.indexOf(what[0], at)) !== -1; at++) {
    let same = 1;
    while (same < what.length && bytes[at + same] === what[same]) same++;
    if (same === what.length) return at;
  }
  return -1;
};

const _parseMultipart = (bytes: Uint8Array, boundary: string): FormData => {
  const form = new FormData();
  const next = _utf8("\r\n--" + boundary);
  const headEnd = _utf8("\r\n\r\n");
  const find = (what: Uint8Array, from: number): number => {
    const at = _indexOf(bytes, what, from);
    if (at === -1) throw new TypeError("The form is cut off or malformed");
    return at;
  };
  // The first boundary may be the very start.
  let at = find(next.subarray(2), 0) + next.length - 2;
  while (!(bytes[at] === 45 && bytes[at + 1] === 45)) {
    const from = find(headEnd, at) + headEnd.length;
    const to = find(next, from);
    const head = new TextDecoder().decode(bytes.subarray(at, from));
    const field = (pattern: RegExp): string | null => {
      const found = pattern.exec(head);
      return found && _unescapeName(found[1] ?? found[2]);
    };
    const name = field(/;\s*name=(?:"([^"]*)"|([^;\s]+))/i);
    const filename = field(/;\s*filename=(?:"([^"]*)"|([^;\s]+))/i);
    if (name === null) throw new TypeError("A part of the form has no name");
    const value = bytes.subarray(from, to);
    form.append(name, filename === null ? new TextDecoder().decode(value)
      : new File([value], filename, { type: /\ncontent-type:[ \t]*([^\r]*)/i.exec(head)?.[1] ?? "text/plain" }));
    at = to + next.length;
  }
  return form;
};

const _parseForm = (type: string, bytes: Uint8Array): FormData => {
  if (/^multipart\/form-data\s*;/i.test(type)) {
    const boundary = /;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(type);
    if (boundary !== null) return _parseMultipart(bytes, boundary[1] ?? boundary[2]);
  }
  if (!/^application\/x-www-form-urlencoded\s*(;|$)/i.test(type)) throw new TypeError("The body is not a form");
  const form = new FormData();
  for (const [name, value] of new URLSearchParams(new TextDecoder().decode(bytes))) form.append(name, value);
  return form;
};
