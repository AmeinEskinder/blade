// Pure git protocol engine for the Artifacts smart-HTTP: pkt-lines, object ids, zlib,
// packfiles, deltas, commits and trees. No platform but Uint8Array and TextEncoder, so the
// same code answers Blade requests and runs under node in tests.
//
// Where git shells to `upload-pack`, this builds undeltified packs: every object whole,
// nothing delta-compressed. Larger than git's packs, always valid. Pushes parse the client's
// pack the same way, resolving both delta forms against the objects already stored.

const _GIT_ZERO = "0000000000000000000000000000000000000000";

class _GitProtoError extends Error {
  status: number;
  code: string;
  numericCode: number;
  constructor(status: number, code: string, numericCode: number, message: string) {
    super(message);
    this.name = "_GitProtoError";
    this.status = status;
    this.code = code;
    this.numericCode = numericCode;
  }
}

const _gitFail = (message: string): never => {
  throw new _GitProtoError(400, "INVALID_INPUT", 10100, message);
};

// The object id git computes: hex SHA-1 of `type SP size NUL content`. A small sync
// implementation, so hashing stays out of the async object store and tests pin it exactly.
const _SHA1_K = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6];

const _sha1 = (bytes: Uint8Array): Uint8Array => {
  const ml = bytes.length;
  const bitLenHi = Math.floor(ml / 0x20000000);
  const bitLenLo = ml << 3;
  const padded = new Uint8Array((((ml + 9 + 63) >> 6) << 6));
  padded.set(bytes);
  padded[ml] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, bitLenHi);
  dv.setUint32(padded.length - 4, bitLenLo);
  let h0 = 0x67452301, h1 = 0xefcdab89, h2 = 0x98badcfe, h3 = 0x10325476, h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = ((x << 1) | (x >>> 31)) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      let f: number, k: number;
      if (i < 20) { f = ((b & c) | (~b & d)) >>> 0; k = _SHA1_K[0]; }
      else if (i < 40) { f = (b ^ c ^ d) >>> 0; k = _SHA1_K[1]; }
      else if (i < 60) { f = ((b & c) | (b & d) | (c & d)) >>> 0; k = _SHA1_K[2]; }
      else { f = (b ^ c ^ d) >>> 0; k = _SHA1_K[3]; }
      const rot = (((a << 5) | (a >>> 27)) >>> 0);
      const t = (rot + f + e + k + w[i]) >>> 0;
      e = d; d = c; c = ((b << 30) | (b >>> 2)) >>> 0; b = a; a = t;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, h0); odv.setUint32(4, h1); odv.setUint32(8, h2); odv.setUint32(12, h3); odv.setUint32(16, h4);
  return out;
};

const _HEX = "0123456789abcdef";

const _toHex = (bytes: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += _HEX[bytes[i] >> 4] + _HEX[bytes[i] & 15];
  return s;
};

const _fromHex = (hex: string): Uint8Array => {
  if (hex.length % 2 !== 0) _gitFail("odd hex length");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    const hi = _HEX.indexOf(hex[2 * i].toLowerCase());
    const lo = _HEX.indexOf(hex[2 * i + 1].toLowerCase());
    if (hi < 0 || lo < 0) _gitFail("not hex");
    out[i] = (hi << 4) | lo;
  }
  return out;
};

// SHA-256 over bytes, hex-encoded: token hashes, delivery ids, dedup keys. SubtleCrypto is
// async everywhere, so callers pass the digest in; node tests use createHash the same way.
const _sha256Hex = async (digest: (bytes: Uint8Array) => Promise<Uint8Array>, bytes: Uint8Array): Promise<string> => {
  return _toHex(await digest(bytes));
};

const _gitObjectId = (type: string, content: Uint8Array): string => {
  const head = new TextEncoder().encode(`${type} ${content.length}\0`);
  const all = new Uint8Array(head.length + content.length);
  all.set(head);
  all.set(content, head.length);
  return _toHex(_sha1(all));
};

// --- zlib: a strict inflate, and stored-block-only deflate -------------------------------
// Pushes must inflate the client's zlib streams; answers wrap stored blocks, which every
// git inflates. Stored blocks need no Huffman tables in either direction.

const _adler32 = (bytes: Uint8Array): number => {
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
};

interface _InflateState {
  data: Uint8Array;
  at: number;
  bits: number;
  nbits: number;
}

const _needBits = (st: _InflateState, n: number): void => {
  while (st.nbits < n) {
    if (st.at >= st.data.length) _gitFail("truncated deflate stream");
    st.bits |= st.data[st.at++] << st.nbits;
    st.nbits += 8;
  }
};

const _takeBits = (st: _InflateState, n: number): number => {
  _needBits(st, n);
  const v = st.bits & ((1 << n) - 1);
  st.bits >>>= n;
  st.nbits -= n;
  return v;
};

// A canonical Huffman decoder that consumes exactly the symbol's bits, via a decode tree.
interface _HuffNode { sym: number; zero: _HuffNode | null; one: _HuffNode | null }

const _buildTree = (lengths: number[]): _HuffNode => {
  const root: _HuffNode = { sym: -1, zero: null, one: null };
  let maxLen = 0;
  for (const l of lengths) if (l > maxLen) maxLen = l;
  const blCount = new Array(maxLen + 1).fill(0) as number[];
  for (const l of lengths) if (l > 0) blCount[l]++;
  const nextCode = new Array(maxLen + 1).fill(0) as number[];
  let code = 0;
  for (let bits = 1; bits <= maxLen; bits++) {
    code = (code + (blCount[bits - 1] ?? 0)) << 1;
    nextCode[bits] = code;
  }
  for (let n = 0; n < lengths.length; n++) {
    const len = lengths[n];
    if (len === 0) continue;
    const c = nextCode[len]++;
    let node = root;
    for (let i = len - 1; i >= 0; i--) {
      const bit = (c >> i) & 1;
      if (bit === 0) {
        node.zero = node.zero ?? { sym: -1, zero: null, one: null };
        node = node.zero;
      } else {
        node.one = node.one ?? { sym: -1, zero: null, one: null };
        node = node.one;
      }
    }
    node.sym = n;
  }
  return root;
};

const _decodeTree = (st: _InflateState, root: _HuffNode): number => {
  let node = root;
  for (;;) {
    const bit = _takeBits(st, 1);
    node = (bit === 0 ? node.zero : node.one) ?? _gitFail("invalid Huffman code") as unknown as _HuffNode;
    if (node.sym >= 0) return node.sym;
  }
};

const _LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const _LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const _DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const _DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const _CODE_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

const _inflateRaw = (st: _InflateState, out: number[]): void => {
  const fixedLit = _buildTree([...Array(144).fill(8), ...Array(112).fill(9), ...Array(24).fill(7), ...Array(8).fill(8)]);
  const fixedDist = _buildTree(Array(32).fill(5));
  for (;;) {
    const last = _takeBits(st, 1);
    const kind = _takeBits(st, 2);
    if (kind === 0) {
      st.bits = 0; st.nbits = 0;
      if (st.at + 4 > st.data.length) _gitFail("truncated stored block");
      const len = st.data[st.at] | (st.data[st.at + 1] << 8);
      const nlen = st.data[st.at + 2] | (st.data[st.at + 3] << 8);
      st.at += 4;
      if ((len ^ 0xffff) !== nlen && ((len ^ nlen) & 0xffff) !== 0xffff) _gitFail("bad stored block lengths");
      if (st.at + len > st.data.length) _gitFail("truncated stored block");
      for (let i = 0; i < len; i++) out.push(st.data[st.at++]);
    } else if (kind === 1 || kind === 2) {
      let litTree: _HuffNode, distTree: _HuffNode;
      if (kind === 1) { litTree = fixedLit; distTree = fixedDist; }
      else {
        const hlit = _takeBits(st, 5) + 257;
        const hdist = _takeBits(st, 5) + 1;
        const hclen = _takeBits(st, 4) + 4;
        const clLens = new Array(19).fill(0) as number[];
        for (let i = 0; i < hclen; i++) clLens[_CODE_ORDER[i]] = _takeBits(st, 3);
        const clTree = _buildTree(clLens);
        const lens: number[] = [];
        while (lens.length < hlit + hdist) {
          const sym = _decodeTree(st, clTree);
          if (sym <= 15) lens.push(sym);
          else if (sym === 16) {
            const prev = lens.length > 0 ? lens[lens.length - 1] : _gitFail("bad repeat");
            // The count is read once: re-reading it in the condition would eat the stream.
            const rep = 3 + _takeBits(st, 2);
            for (let i = 0; i < rep; i++) lens.push(prev as number);
          } else if (sym === 17) {
            const rep = 3 + _takeBits(st, 3);
            for (let i = 0; i < rep; i++) lens.push(0);
          } else {
            const rep = 11 + _takeBits(st, 7);
            for (let i = 0; i < rep; i++) lens.push(0);
          }
        }
        litTree = _buildTree(lens.slice(0, hlit));
        distTree = _buildTree(lens.slice(hlit, hlit + hdist));
      }
      for (;;) {
        const sym = _decodeTree(st, litTree);
        if (sym < 256) out.push(sym);
        else if (sym === 256) break;
        else {
          const li = sym - 257;
          if (li < 0 || li >= _LENGTH_BASE.length) _gitFail("bad length symbol");
          const length = (_LENGTH_BASE[li] as number) + _takeBits(st, _LENGTH_EXTRA[li] as number);
          const dsym = _decodeTree(st, distTree);
          if (dsym < 0 || dsym >= _DIST_BASE.length) _gitFail("bad distance symbol");
          const dist = (_DIST_BASE[dsym] as number) + _takeBits(st, _DIST_EXTRA[dsym] as number);
          if (dist > out.length || dist <= 0) _gitFail("bad match distance");
          for (let i = 0; i < length; i++) out.push(out[out.length - dist] as number);
        }
      }
    } else {
      _gitFail("bad block type");
    }
    if (last === 1) return;
  }
};

// Inflate one zlib stream: header, raw deflate, Adler-32. Answers the content and the
// offset just past the stream, so pack parsing walks entries in one pass.
const _zlibInflate = (data: Uint8Array, at: number): { content: Uint8Array; next: number } => {
  if (at + 2 > data.length) _gitFail("truncated zlib header");
  const cmf = data[at], flg = data[at + 1];
  if ((cmf & 0x0f) !== 8) _gitFail("not deflate");
  if ((((cmf << 8) | flg) % 31) !== 0) _gitFail("bad zlib header");
  if ((flg & 0x20) !== 0) _gitFail("preset dictionary");
  const st: _InflateState = { data, at: at + 2, bits: 0, nbits: 0 };
  const out: number[] = [];
  _inflateRaw(st, out);
  // A block ends mid-byte whenever its last code does: the rest of the byte is padding,
  // and the Adler-32 starts at the next one. Almost every Huffman stream ends this way.
  st.bits = 0;
  st.nbits = 0;
  if (st.at + 4 > data.length) _gitFail("truncated Adler-32");
  const want = (((data[st.at] << 24) | (data[st.at + 1] << 16) | (data[st.at + 2] << 8) | data[st.at + 3]) >>> 0);
  const content = new Uint8Array(out);
  if (_adler32(content) !== want) _gitFail("Adler-32 mismatch");
  return { content, next: st.at + 4 };
};

// Wrap bytes in a zlib stream of stored blocks: no compression, always valid.
const _zlibStored = (bytes: Uint8Array): Uint8Array => {
  const blocks = Math.max(1, Math.ceil(bytes.length / 65535));
  const out = new Uint8Array(2 + bytes.length + 5 * blocks + 4);
  out[0] = 0x78; out[1] = 0x01;
  let at = 2;
  for (let b = 0; b < blocks; b++) {
    const start = b * 65535;
    const len = Math.min(65535, bytes.length - start);
    const last = b === blocks - 1 ? 1 : 0;
    out[at++] = last;
    out[at++] = len & 0xff; out[at++] = (len >> 8) & 0xff;
    out[at++] = (~len) & 0xff; out[at++] = ((~len) >> 8) & 0xff;
    out.set(bytes.subarray(start, start + len), at);
    at += len;
  }
  const adler = _adler32(bytes);
  out[at++] = (adler >>> 24) & 0xff; out[at++] = (adler >>> 16) & 0xff;
  out[at++] = (adler >>> 8) & 0xff; out[at++] = adler & 0xff;
  return out.subarray(0, at);
};

// --- pkt-lines -------------------------------------------------------------------------

const _pktLine = (line: string): Uint8Array => {
  const body = new TextEncoder().encode(line);
  if (body.length + 4 > 65535) _gitFail("pkt-line too long");
  const head = new TextEncoder().encode((body.length + 4).toString(16).padStart(4, "0"));
  const out = new Uint8Array(body.length + 4);
  out.set(head);
  out.set(body, 4);
  return out;
};

const _pktFlush = (): Uint8Array => new TextEncoder().encode("0000");

const _pktDelim = (): Uint8Array => new TextEncoder().encode("0001");

const _concat = (parts: Uint8Array[]): Uint8Array => {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

// Split a pkt-line stream into lines, stopping at the first flush. `delim` (0001) ends
// the section the same way. Anything else malformed fails, the way receive-pack refuses
// what it cannot account for.
const _pktLines = (buf: Uint8Array, start: number): { lines: string[]; next: number; ended: boolean } => {
  const lines: string[] = [];
  let at = start;
  for (;;) {
    if (at + 4 > buf.length) return { lines, next: at, ended: true };
    const len = parseInt(new TextDecoder().decode(buf.subarray(at, at + 4)), 16);
    if (Number.isNaN(len) || len < 0 || len > 65535) _gitFail("bad pkt-line length");
    if (len === 0 || len === 1) return { lines, next: at + 4, ended: true };
    if (len < 4 || at + len > buf.length) _gitFail("truncated pkt-line");
    const line = new TextDecoder().decode(buf.subarray(at + 4, at + len));
    at += len;
    if (line.endsWith("\n")) lines.push(line.slice(0, -1));
    else lines.push(line);
  }
};

// --- commits and trees -------------------------------------------------------------------

interface _CommitInfo {
  tree: string;
  parents: string[];
  message: string;
  authorName: string;
  authorEmail: string;
  authoredAt: number;
  committerName: string;
  committerEmail: string;
  committedAt: number;
}

const _parseIdentity = (value: string): { name: string; email: string; at: number } => {
  const m = /^(.*) <([^<>]*)> (\d+)( [+-]\d{4})?$/.exec(value);
  if (!m) return { name: value, email: "", at: 0 };
  return { name: m[1] ?? "", email: m[2] ?? "", at: Number(m[3] ?? 0) };
};

const _parseCommit = (content: Uint8Array): _CommitInfo => {
  const text = new TextDecoder().decode(content);
  const blank = text.indexOf("\n\n");
  const head = blank < 0 ? text : text.slice(0, blank);
  const message = blank < 0 ? "" : text.slice(blank + 2);
  let tree = "";
  const parents: string[] = [];
  let author = "", committer = "";
  for (const line of head.split("\n")) {
    if (line.startsWith("tree ")) tree = line.slice(5).trim();
    else if (line.startsWith("parent ")) parents.push(line.slice(7).trim());
    else if (line.startsWith("author ")) author = line.slice(7);
    else if (line.startsWith("committer ")) committer = line.slice(10);
  }
  if (!/^[0-9a-f]{40}$/.test(tree)) _gitFail("commit has no tree");
  const a = _parseIdentity(author);
  const c = _parseIdentity(committer);
  return {
    tree, parents, message,
    authorName: a.name, authorEmail: a.email, authoredAt: a.at,
    committerName: c.name, committerEmail: c.email, committedAt: c.at,
  };
};

interface _TreeEntry {
  mode: string;
  name: string;
  hash: string;
  kind: string;
}

const _parseTree = (content: Uint8Array): _TreeEntry[] => {
  const entries: _TreeEntry[] = [];
  let at = 0;
  const text = new TextDecoder().decode(content);
  while (at < content.length) {
    const space = text.indexOf(" ", at);
    if (space < 0) _gitFail("bad tree entry");
    const mode = text.slice(at, space);
    const nul = content.indexOf(0, space);
    if (nul < 0 || nul + 21 > content.length) _gitFail("bad tree entry");
    const name = new TextDecoder().decode(content.subarray(space + 1, nul));
    const hash = _toHex(content.subarray(nul + 1, nul + 21));
    const kind = mode === "40000" || mode === "040000" ? "tree" : mode === "160000" ? "commit" : "blob";
    entries.push({ mode: mode.padStart(6, "0"), name, hash, kind });
    at = nul + 21;
  }
  return entries;
};

const _parseTag = (content: Uint8Array): { object: string; type: string } => {
  const text = new TextDecoder().decode(content);
  let object = "", type = "";
  for (const line of text.split("\n")) {
    if (line === "") break;
    if (line.startsWith("object ")) object = line.slice(7).trim();
    else if (line.startsWith("type ")) type = line.slice(5).trim();
  }
  if (!/^[0-9a-f]{40}$/.test(object)) _gitFail("tag has no object");
  return { object, type };
};

// --- packfiles -----------------------------------------------------------------------------

const _PACK_TYPES: Record<number, string> = { 1: "commit", 2: "tree", 3: "blob", 4: "tag", 6: "ofs-delta", 7: "ref-delta" };

// The upload-pack answer: `NAK` (this server never narrows to a common base; every pack
// carries the full closure) followed by the pack. Real `git-http-backend` answers the same
// `0008NAK` to a have-less clone, and git reads the response as pkt-lines first.
const _nakPack = (objects: { sha: string; type: string; content: Uint8Array }[]): Uint8Array => {
  return _concat([_pktLine("NAK\n"), _buildPack(objects)]);
};

// Build a pack of whole objects: header, one entry each, SHA-1 trailer.
const _buildPack = (objects: { sha: string; type: string; content: Uint8Array }[]): Uint8Array => {
  const typeNo: Record<string, number> = { commit: 1, tree: 2, blob: 3, tag: 4 };
  const parts: Uint8Array[] = [new TextEncoder().encode("PACK")];
  const head = new Uint8Array(8);
  new DataView(head.buffer).setUint32(0, 2);
  new DataView(head.buffer).setUint32(4, objects.length);
  parts.push(head);
  for (const obj of objects) {
    const type = typeNo[obj.type] ?? _gitFail(`cannot pack ${obj.type}`);
    const deflated = _zlibStored(obj.content);
    let size = obj.content.length;
    const hbytes: number[] = [(type << 4) | (size & 15)];
    size >>>= 4;
    while (size > 0) {
      hbytes[hbytes.length - 1] |= 0x80;
      hbytes.push(size & 0x7f);
      size >>>= 7;
    }
    parts.push(new Uint8Array(hbytes));
    parts.push(deflated);
  }
  const body = _concat(parts);
  const trailer = _sha1(body);
  const out = new Uint8Array(body.length + 20);
  out.set(body);
  out.set(trailer, body.length);
  return out;
};

const _readVarInt = (data: Uint8Array, at: number): { value: number; next: number } => {
  let value = 0, shift = 0, pos = at;
  for (;;) {
    if (pos >= data.length) _gitFail("truncated varint");
    const b = data[pos++] as number;
    value |= (b & 0x7f) << shift;
    shift += 7;
    if ((b & 0x80) === 0) break;
    if (shift > 35) _gitFail("varint too long");
  }
  return { value, next: pos };
};

const _applyDelta = (base: Uint8Array, delta: Uint8Array): Uint8Array => {
  let at = 0;
  const readSize = (): number => {
    const r = _readVarInt(delta, at);
    at = r.next;
    return r.value;
  };
  const baseSize = readSize();
  const resultSize = readSize();
  if (baseSize !== base.length) _gitFail("delta base size mismatch");
  const out = new Uint8Array(resultSize);
  let pos = 0;
  while (at < delta.length) {
    const op = delta[at++] as number;
    if ((op & 0x80) !== 0) {
      let off = 0, size = 0;
      if ((op & 0x01) !== 0) off |= delta[at++] as number;
      if ((op & 0x02) !== 0) off |= (delta[at++] as number) << 8;
      if ((op & 0x04) !== 0) off |= (delta[at++] as number) << 16;
      if ((op & 0x08) !== 0) off |= (delta[at++] as number) << 24;
      if ((op & 0x10) !== 0) size |= delta[at++] as number;
      if ((op & 0x20) !== 0) size |= (delta[at++] as number) << 8;
      if ((op & 0x40) !== 0) size |= (delta[at++] as number) << 16;
      if (size === 0) size = 0x10000;
      if (off + size > base.length || pos + size > resultSize) _gitFail("delta copy out of range");
      out.set(base.subarray(off, off + size), pos);
      pos += size;
    } else if (op !== 0) {
      if (at + op > delta.length || pos + op > resultSize) _gitFail("delta insert out of range");
      out.set(delta.subarray(at, at + op), pos);
      at += op;
      pos += op;
    } else {
      _gitFail("bad delta opcode");
    }
  }
  if (pos !== resultSize) _gitFail("delta size mismatch");
  return out;
};

interface _ParsedObject {
  sha: string;
  type: string;
  content: Uint8Array;
}

// Resolve the pack's deltas against its own entries plus `have` (sha to content).
// Kept separate from parsing so the serving layer supplies the store.
const _resolveDeltas = (
  buf: Uint8Array, have: (sha: string) => { type: string; content: Uint8Array } | null,
): _ParsedObject[] => {
  if (buf.length < 12 || new TextDecoder().decode(buf.subarray(0, 4)) !== "PACK") _gitFail("not a packfile");
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const version = dv.getUint32(4);
  if (version !== 2 && version !== 3) _gitFail(`unsupported pack version ${version}`);
  const count = dv.getUint32(8);
  if (_toHex(_sha1(buf.subarray(0, buf.length - 20))) !== _toHex(buf.subarray(buf.length - 20))) {
    _gitFail("pack checksum mismatch");
  }
  const objects: _ParsedObject[] = [];
  const byOffset = new Map<number, _ParsedObject>();
  interface _Pending { baseOff: number; baseSha: string | null; delta: Uint8Array }
  const pending: _Pending[] = [];
  let at = 12;
  const end = buf.length - 20;
  for (let i = 0; i < count; i++) {
    if (at >= end) _gitFail("truncated pack");
    const entryOff = at;
    let b = buf[at++] as number;
    const typeNo = (b >> 4) & 7;
    let size = b & 15, shift = 4;
    while ((b & 0x80) !== 0) {
      if (at >= end) _gitFail("truncated pack header");
      b = buf[at++] as number;
      size |= (b & 0x7f) << shift;
      shift += 7;
    }
    if (typeNo === 6) {
      let baseOff = 0;
      b = buf[at++] as number;
      baseOff = b & 0x7f;
      while ((b & 0x80) !== 0) {
        if (at >= end) _gitFail("truncated ofs-delta header");
        b = buf[at++] as number;
        baseOff = ((baseOff + 1) << 7) | (b & 0x7f);
      }
      const inflated = _zlibInflate(buf, at);
      at = inflated.next;
      pending.push({ baseOff: entryOff - baseOff, baseSha: null, delta: inflated.content });
    } else if (typeNo === 7) {
      if (at + 20 > end) _gitFail("truncated ref-delta header");
      const sha = _toHex(buf.subarray(at, at + 20));
      at += 20;
      const inflated = _zlibInflate(buf, at);
      at = inflated.next;
      pending.push({ baseOff: -1, baseSha: sha, delta: inflated.content });
    } else {
      const type = _PACK_TYPES[typeNo] ?? _gitFail(`bad pack type ${typeNo}`);
      const inflated = _zlibInflate(buf, at);
      at = inflated.next;
      if (inflated.content.length !== size) _gitFail("pack size mismatch");
      const sha = _gitObjectId(type, inflated.content);
      const obj = { sha, type, content: inflated.content };
      objects.push(obj);
      byOffset.set(entryOff, obj);
    }
  }
  if (at !== end) _gitFail("trailing bytes are not a packfile");
  const bySha = new Map(objects.map((o) => [o.sha, o]));
  const resolveBase = (p: _Pending): { type: string; content: Uint8Array } => {
    if (p.baseSha !== null) {
      return bySha.get(p.baseSha) ?? have(p.baseSha) ?? _gitFail(`delta base ${p.baseSha} is missing`);
    }
    return byOffset.get(p.baseOff) ?? _gitFail("delta base precedes the pack");
  };
  // Deltas may stack; resolve in passes until none remains.
  let rest = pending;
  for (let pass = 0; pass <= rest.length + 1; pass++) {
    if (rest.length === 0) break;
    const next: _Pending[] = [];
    let progressed = false;
    for (const p of rest) {
      let base: { type: string; content: Uint8Array } | null = null;
      try {
        base = resolveBase(p);
      } catch {
        base = null;
      }
      if (base === null) { next.push(p); continue; }
      const content = _applyDelta(base.content, p.delta);
      const sha = _gitObjectId(base.type, content);
      const obj = { sha, type: base.type, content };
      objects.push(obj);
      bySha.set(sha, obj);
      progressed = true;
    }
    if (next.length === rest.length && !progressed) _gitFail("unresolvable delta");
    rest = next;
  }
  return objects;
};

// --- advertisements ------------------------------------------------------------------------

const _advertise = (lines: string[]): Uint8Array => {
  const parts = lines.map(_pktLine);
  parts.push(_pktFlush());
  return _concat(parts);
};

// The upload-pack advertisement: one line per ref by its real name, the first carrying
// the (empty) capability list plus a `symref=HEAD:<default>` so the clone checks out the
// default branch instead of landing detached. No refs at all advertises nothing, and the
// client reports the repository empty, the way it does against git's own empty repositories.
const _advertiseUpload = (refs: { sha: string; name: string }[], headTarget?: string): Uint8Array => {
  const service = _pktLine("# service=git-upload-pack\n");
  if (refs.length === 0) return _concat([service, _pktFlush()]);
  const symref = headTarget !== undefined && headTarget !== "" ? ` symref=HEAD:${headTarget}` : "";
  const lines = refs.map((r, i) => (i === 0 ? `${r.sha} ${r.name}\0${symref}\n` : `${r.sha} ${r.name}\n`));
  return _concat([service, _pktFlush(), _advertise(lines)]);
};

// Protocol v2 (what current git sends with `Git-Protocol: version=2`): the info/refs
// answer carries no `# service` line, just the version and the capabilities. Byte-compared
// against real `git-http-backend`: `agent`, `ls-refs=unborn`, `fetch=... wait-for-done`
// (no `shallow`: every pack here carries the full closure), `server-option`, `object-format`.
const _advertiseV2 = (): Uint8Array => {
  return _advertise(["version 2\n", "agent=blade\n", "ls-refs=unborn\n", "fetch=wait-for-done\n", "server-option\n", "object-format=sha1\n"]);
};

interface _V2Ask {
  command: string;
  args: string[];
}

// One v2 command: `command=<name>`, capability lines without newlines, `0001`, argument
// lines with newlines, flush. Byte-compared against real client requests: the command line
// may or may not end in a newline, capabilities never do, arguments always do.
const _parseV2Ask = (body: Uint8Array): _V2Ask => {
  const { lines, next, ended } = _pktLines(body, 0);
  if (!ended) _gitFail("truncated v2 request");
  if (lines.length === 0) _gitFail("empty v2 request");
  const command = lines[0] ?? "";
  if (!command.startsWith("command=") || command.length <= "command=".length) _gitFail("bad v2 command");
  const rest = _pktLines(body, next);
  if (!rest.ended || rest.next !== body.length) _gitFail("truncated v2 arguments");
  return { command: command.slice("command=".length), args: rest.lines };
};

// The ls-refs answer: HEAD first (with its symref target when asked), then the refs the
// prefixes select, peeled tags when asked. An empty repository answers one `unborn` line
// naming HEAD's target, the way the backend does, so the clone reports empty instead of failing.
const _lsRefs = (
  refs: { sha: string; name: string; peeled: string | null }[],
  headTarget: string,
  opts: { symrefs: boolean; peel: boolean; prefixes: string[]; unborn: boolean },
): Uint8Array => {
  const lines: string[] = [];
  if (refs.length === 0) {
    if (opts.unborn) lines.push(`unborn HEAD symref-target:${headTarget}\n`);
    return _advertise(lines);
  }
  const wanted = (name: string): boolean => {
    if (opts.prefixes.length === 0) return true;
    if (name === "HEAD") return opts.prefixes.some((p) => "HEAD".startsWith(p));
    return opts.prefixes.some((p) => name.startsWith(p));
  };
  const headSha = refs.find((r) => r.name === headTarget)?.sha;
  if (headSha !== undefined && wanted("HEAD")) {
    lines.push(opts.symrefs ? `${headSha} HEAD symref-target:${headTarget}\n` : `${headSha} HEAD\n`);
  }
  for (const r of refs) {
    if (!wanted(r.name)) continue;
    lines.push(`${r.sha} ${r.name}\n`);
    if (opts.peel && r.peeled !== null) lines.push(`${r.peeled} ${r.name}^{}\n`);
  }
  return _advertise(lines);
};

// A pkt-line over raw bytes: the sideband wrapper needs payloads no string can hold.
// The v2 fetch answer is one `packfile` line, then the band-1 chunks below: no NAK,
// v2 clients read the section instead of pkt-lines first.
const _pktLineRaw = (payload: Uint8Array): Uint8Array => {
  if (payload.length + 4 > 65535) _gitFail("pkt-line too long");
  const head = new TextEncoder().encode((payload.length + 4).toString(16).padStart(4, "0"));
  const out = new Uint8Array(payload.length + 4);
  out.set(head);
  out.set(payload, 4);
  return out;
};

const _packfilePack = (objects: { sha: string; type: string; content: Uint8Array }[]): Uint8Array => {
  // The packfile section carries the pack sideband-wrapped: each chunk is a pkt-line
  // whose first payload byte is band 1 (pack data), and a flush closes the response.
  // Byte-compared against git-http-backend, which answers the same shape to a v2 fetch.
  const pack = _buildPack(objects);
  const parts = [_pktLine("packfile\n")];
  for (let at = 0; at < pack.length; at += 32768) {
    const chunk = pack.subarray(at, Math.min(at + 32768, pack.length));
    const banded = new Uint8Array(chunk.length + 1);
    banded[0] = 1;
    banded.set(chunk, 1);
    parts.push(_pktLineRaw(banded));
  }
  parts.push(_pktFlush());
  return _concat(parts);
};

// The receive-pack advertisement: zero-id HEAD for an empty repository, else one line
// per ref by its real name plus peeled tags, carrying report-status, delete-refs and the
// HEAD symref so clients know the default branch.
const _advertiseReceive = (refs: { sha: string; name: string; peeled: string | null }[], headTarget?: string): Uint8Array => {
  const service = _pktLine("# service=git-receive-pack\n");
  const flush = _pktFlush();
  const symref = headTarget !== undefined && headTarget !== "" ? ` symref=HEAD:${headTarget}` : "";
  const caps = `report-status delete-refs${symref}`;
  const lines: string[] = [];
  if (refs.length === 0) {
    lines.push(`${_GIT_ZERO} HEAD\0${caps}\n`);
  } else {
    refs.forEach((r, i) => {
      lines.push(i === 0 ? `${r.sha} ${r.name}\0${caps}\n` : `${r.sha} ${r.name}\n`);
      if (r.peeled !== null) lines.push(`${r.peeled} ${r.name}^{}\n`);
    });
  }
  return _concat([service, flush, _advertise(lines)]);
};

interface _UploadAsk {
  wants: string[];
}

const _parseUploadAsk = (body: Uint8Array): _UploadAsk => {
  const { lines } = _pktLines(body, 0);
  const wants: string[] = [];
  for (const raw of lines) {
    const line = raw.split("\0")[0] ?? raw;
    if (line.startsWith("want ")) {
      const sha = line.slice(5).trim();
      if (!/^[0-9a-f]{40}$/.test(sha)) _gitFail(`bad want ${sha}`);
      wants.push(sha);
    } else if (line.startsWith("have ") || line === "done") {
      continue;
    } else {
      _gitFail(`unexpected upload-pack line ${line.slice(0, 32)}`);
    }
  }
  if (wants.length === 0) _gitFail("no wants");
  return { wants };
};

interface _PushCommand {
  old: string;
  new: string;
  ref: string;
}

interface _ReceiveAsk {
  commands: _PushCommand[];
  reportStatus: boolean;
  packAt: number;
}

const _parseReceiveAsk = (body: Uint8Array): _ReceiveAsk => {
  const { lines, next } = _pktLines(body, 0);
  const commands: _PushCommand[] = [];
  let reportStatus = false;
  for (const raw of lines) {
    const [cmd, caps] = raw.split("\0");
    if (caps !== undefined) {
      for (const cap of caps.split(" ")) {
        if (cap === "report-status") reportStatus = true;
        else if (cap === "") continue;
        // Capabilities vary by client version (side-band-64k, object-format=, quiet,
        // push-cert, ...): the server answers the same pack either way, so unknown
        // capabilities are ignored rather than refused.
        else continue;
      }
    }
    const parts = (cmd ?? "").split(" ");
    if (parts.length !== 3) _gitFail("bad receive-pack command");
    const [old, nextSha, ref] = parts as [string, string, string];
    if (!/^[0-9a-f]{40}$/.test(old ?? "") || !/^[0-9a-f]{40}$/.test(nextSha ?? "")) _gitFail("bad receive-pack command");
    if ((ref ?? "").length === 0) _gitFail("bad receive-pack command");
    commands.push({ old: old as string, new: nextSha as string, ref: ref as string });
  }
  if (commands.length === 0) _gitFail("no commands");
  return { commands, reportStatus, packAt: next };
};

// A `git bundle` body: `# v2 git bundle`, ref lines, a blank line, then a packfile.
// Thin bundles (prerequisite `-` lines) are refused: their bases are not here.
const _parseBundle = (body: Uint8Array): { refs: { sha: string; name: string }[]; pack: Uint8Array } => {
  let head = 0;
  const text = new TextDecoder().decode(body.subarray(0, Math.min(body.length, 1 << 20)));
  if (!text.startsWith("# v2 git bundle\n")) _gitFail("not a v2 git bundle");
  head = "# v2 git bundle\n".length;
  const refs: { sha: string; name: string }[] = [];
  for (;;) {
    const nl = text.indexOf("\n", head);
    if (nl < 0) _gitFail("truncated bundle header");
    const line = text.slice(head, nl);
    head = nl + 1;
    if (line === "") break;
    if (line.startsWith("-")) _gitFail("thin bundles are not supported");
    if (line.startsWith("#")) continue;
    const m = /^([0-9a-f]{40}) (.+)$/.exec(line) ?? _gitFail("bad bundle ref line");
    refs.push({ sha: m[1] as string, name: m[2] as string });
    if (head > body.length) _gitFail("truncated bundle header");
  }
  return { refs, pack: body.subarray(head) };
};
