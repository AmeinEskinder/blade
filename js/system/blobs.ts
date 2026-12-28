// Values of any size, for Cache, KV and R2: a blob is a row in `blobs` and its pieces in `chunks`.
//
// A blob is written before anything refers to it, over many turns, and one that was replaced may
// still be being read. So blobs nothing refers to carry the time since when, in `unused`, and go
// away some time after it. That also cleans up after an upload that broke off, however it did.

const _KEEP_UNUSED_MS = 600000;

/// A blob the store keeps: its row's id, and its size in bytes.
interface BlobRef {
  id: unknown;
  size: number;
}
/// A body the store writes: bytes, a stream, or nothing.
type BlobBody = Uint8Array | ReadableStream | null | undefined;

// Only stored bytes change. Offsets and sizes always count plaintext.
type ChunkTransform = (bytes: Uint8Array, id: unknown, offset: number) => Uint8Array;

class _BlobStore extends DurableObject {
  // A slow stream may spend the entire grace period waiting for one chunk.
  declare _writing: Set<unknown>;

  constructor(ctx: DurableObjectCtx, env: Env) {
    super(ctx, env);
    this._writing = new Set();
    this._sql("CREATE TABLE IF NOT EXISTS blobs(id INTEGER PRIMARY KEY, unused INTEGER)");
    this._sql("CREATE INDEX IF NOT EXISTS blobs_unused ON blobs(unused)");
    this._sql("CREATE TABLE IF NOT EXISTS chunks(blob INTEGER NOT NULL, at INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (blob, at))");
  }

  _sql(query: unknown, ...params: unknown[]): SqlRow[] { return this.ctx.storage.sql.exec(query, ...params).toArray(); }

  // The other end of js/stores.ts: the method gets the body last, and may answer with one.
  async fetch(request: Request): Promise<Response> {
    const [method, ...args] = _fromHeader(request.headers) as [string, ...unknown[]];
    const { result = null, body = null } = await (this as unknown as Record<string, (...args: unknown[]) => Promise<{ result?: unknown; body?: BlobBody }>>)[method](...args, request.body) ?? {};
    return new Response(body, { headers: { [_CALL]: _toHeader(result) } });
  }

  // Stores a body and returns `{ id, size }`. The blob is unused until `_use`.
  async _write(body: BlobBody, limit: number = Infinity, onChunk?: (bytes: Uint8Array) => void, seal?: ChunkTransform): Promise<BlobRef> {
    const [{ id }] = this._sql("INSERT INTO blobs(unused) VALUES (?) RETURNING id", Date.now());
    this._writing.add(id);
    // Small pieces are kept together, or a slow sender would make a row for every few bytes.
    let held: unknown[] = [];
    let heldSize = 0;
    let size = 0;
    const store = async (): Promise<void> => {
      const at = size - heldSize;
      const bytes = await _collect(held, Infinity);
      this._sql("INSERT INTO chunks VALUES (?, ?, ?)", id, at, seal ? seal(bytes, id, at) : bytes);
      this._sql("UPDATE blobs SET unused = ? WHERE id = ?", Date.now(), id);
      held = [];
      heldSize = 0;
    };
    try {
      await this._schedule();
      for await (const piece of body ?? []) {
        const bytes = piece as Uint8Array;
        if (onChunk !== undefined) onChunk(bytes);
        held.push(bytes);
        heldSize += bytes.length;
        size += bytes.length;
        if (size > limit) throw new RangeError("The value is larger than " + limit + " bytes");
        if (heldSize >= _PIECE) await store();
      }
      if (heldSize > 0) await store();
    } catch (e) {
      // Nobody reads it yet. An object that is full needs the room now.
      await this._erase(id);
      throw e;
    } finally {
      this._writing.delete(id);
    }
    return { id, size };
  }
  _use({ id }: { id: unknown }): void { this._sql("UPDATE blobs SET unused = NULL WHERE id = ?", id); }
  _release({ id }: { id: unknown }): void { this._sql("UPDATE blobs SET unused = ? WHERE id = ?", Date.now(), id); }

  // `length` bytes from `offset` of the blobs after each other.
  _read(blobs: BlobRef[], offset: number, length: number, open?: ChunkTransform): ReadableStream<Uint8Array> {
    let next = 0;
    return new ReadableStream({
      type: "bytes",
      pull: (controller) => {
        if (length === 0) return _closeBytes(controller);
        while (offset >= blobs[next].size) offset -= blobs[next++].size;
        const [chunk] = this._sql("SELECT at, bytes FROM chunks WHERE blob = ? AND at <= ? ORDER BY at DESC LIMIT 1", blobs[next].id, offset);
        if (!chunk) throw new Error("The value was replaced too long ago to read on");
        const at = Number(chunk.at);
        const bytes = new Uint8Array(chunk.bytes as ArrayBuffer);
        const plain = open ? open(bytes, blobs[next].id, at) : bytes;
        const piece = plain.subarray(offset - at, offset - at + length);
        offset += piece.length;
        length -= piece.length;
        controller.enqueue(piece);
      },
    }, { highWaterMark: 0 });
  }

  // A subclass says when it has something to expire itself, and does it.
  _nextExpiry(): number | null { return null; }
  _expire(): void {}

  async _schedule(): Promise<void> {
    const [{ unused }] = this._sql("SELECT MIN(unused) AS unused FROM blobs");
    const times = [unused === null ? null : (unused as number) + _KEEP_UNUSED_MS, this._nextExpiry()].filter((at): at is number => at !== null);
    if (times.length > 0) await this.ctx.storage.setAlarm(Math.max(Date.now(), Math.min(...times)));
    else await this.ctx.storage.deleteAlarm();
  }

  async alarm(): Promise<void> {
    this._expire();
    const cutoff = Date.now() - _KEEP_UNUSED_MS;
    for (const { id } of this._sql("SELECT id FROM blobs WHERE unused <= ? ORDER BY unused LIMIT 128", cutoff)) {
      // An earlier erase may have yielded. Check the reference again.
      if (this._writing.has(id)) {
        this._sql("UPDATE blobs SET unused = ? WHERE id = ? AND unused <= ?", Date.now(), id, cutoff);
      } else if (this._sql("SELECT 1 FROM blobs WHERE id = ? AND unused <= ?", id, cutoff).length) {
        await this._erase(id);
      }
    }
    await this._schedule();
  }
  async _erase(id: unknown): Promise<void> {
    // A few at a time: a turn is too short for all the pieces of a large one.
    while (this._sql("DELETE FROM chunks WHERE blob = ? AND at IN (SELECT at FROM chunks WHERE blob = ? LIMIT 500) RETURNING at", id, id).length > 0) await scheduler.wait(0);
    this._sql("DELETE FROM blobs WHERE id = ?", id);
  }
}

// Keys in the order of their bytes, from the first with `prefix` that is after `cursor`.
const _KEY_RANGE = "key >= ? AND key > ? AND key < ? || char(1114111)";
const _keyRange = (prefix: unknown, cursor: unknown): unknown[] => [prefix, cursor === null ? "" : _fromCursor(cursor as string), prefix];
const _toCursor = (key: string): string => new TextEncoder().encode(key).toBase64();
const _fromCursor = (cursor: string): string => new TextDecoder().decode(Uint8Array.fromBase64(cursor));
