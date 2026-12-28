// pkg/rewriter owns the tokenizer, open-element stack and selector state.
// The binding owns JS callbacks, their edits and the two stream readers.
type HTMLContent = string | ReadableStream | Response;
interface ContentOptions { html?: boolean }
type HTMLPiece = string | { stream: ReadableStream; html: boolean };
type HTMLCallback<T> = (token: T) => void | Promise<void>;

interface HTMLEdits<T, C = HTMLContent> {
  before(content: C, options?: ContentOptions): T;
  after(content: C, options?: ContentOptions): T;
  remove(): T;
}
interface HTMLNode<T, C = HTMLContent> extends HTMLEdits<T, C> {
  readonly removed: boolean;
  replace(content: C, options?: ContentOptions): T;
}
interface EndTag extends HTMLEdits<EndTag> { name: string }
interface Element extends HTMLNode<Element> {
  tagName: string;
  readonly namespaceURI: string;
  readonly attributes: IterableIterator<[string, string]>;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): Element;
  removeAttribute(name: string): Element;
  prepend(content: HTMLContent, options?: ContentOptions): Element;
  append(content: HTMLContent, options?: ContentOptions): Element;
  setInnerContent(content: HTMLContent, options?: ContentOptions): Element;
  removeAndKeepContent(): Element;
  onEndTag(callback: HTMLCallback<EndTag>): void;
}
interface TextChunk extends HTMLNode<TextChunk> {
  readonly text: string;
  readonly lastInTextNode: boolean;
}
interface Comment extends HTMLNode<Comment, string> { text: string }
interface Doctype { readonly name: string | null; readonly publicId: string | null; readonly systemId: string | null }
interface DocumentEnd { append(content: string, options?: ContentOptions): DocumentEnd }

interface HTMLHandlers {
  text?: HTMLCallback<TextChunk>;
  comments?: HTMLCallback<Comment>;
}
interface HTMLElementHandlers extends HTMLHandlers { element?: HTMLCallback<Element> }
interface HTMLDocumentHandlers extends HTMLHandlers { doctype?: HTMLCallback<Doctype>; end?: HTMLCallback<DocumentEnd> }
type HTMLRule = { selector: string; handler: HTMLElementHandlers } | { selector: null; handler: HTMLDocumentHandlers };

const _htmlEscape = (s: string): string => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const _htmlContent = (content: HTMLContent, options?: ContentOptions): HTMLPiece => {
  const html = Boolean(options?.html);
  if (content instanceof Response) content = content.body ?? "";
  if (content instanceof ReadableStream) return { stream: content, html };
  return html ? String(content) : _htmlEscape(String(content));
};
const _htmlName = (value: string, tag: boolean): string => {
  const name = String(value);
  if (!name) throw new TypeError("Parser error: " + (tag ? "Tag" : "Attribute") + " name can't be empty.");
  if (tag && !/^[a-zA-Z]/.test(name)) {
    throw new TypeError("Parser error: The first character of the tag name should be an ASCII alphabetical character.");
  }
  const bad = (tag ? /[ \t\n\f\r/>]/ : /[ \t\n\f\r/>=]/).exec(name);
  if (bad) throw new TypeError("Parser error: `" + bad[0] + "` character is forbidden in the " + (tag ? "tag" : "attribute") + " name");
  return name;
};

// A handler may keep the token through an await. It loses access as soon as
// the callbacks for that token finish, including when one throws.
class _HTMLEdit {
  valid = true;
  before: HTMLPiece[] = [];
  after: HTMLPiece[] = [];
  removed = false;
  replacement: HTMLPiece = "";
  check(): void {
    if (!this.valid) throw new TypeError("This content token is no longer valid. Content tokens are only valid during the execution of the relevant content handler.");
  }
  output(original: string): HTMLPiece[] {
    return [...this.before, this.removed ? this.replacement : original, ...this.after.reverse()];
  }
}

const _htmlEdits = <T>(edit: _HTMLEdit): HTMLEdits<T> => ({
  before(this: T, content, options) { edit.check(); edit.before.push(_htmlContent(content, options)); return this; },
  after(this: T, content, options) { edit.check(); edit.after.push(_htmlContent(content, options)); return this; },
  remove(this: T) { edit.check(); edit.removed = true; edit.replacement = ""; return this; },
});
const _htmlNode = <T>(edit: _HTMLEdit): Omit<HTMLNode<T>, "removed"> => ({
  ..._htmlEdits<T>(edit),
  replace(this: T, content, options) {
    edit.check();
    edit.removed = true;
    edit.replacement = _htmlContent(content, options);
    return this;
  },
});

// After a start tag is emitted, only the edits due at its end and the
// indices of its scoped handlers remain. No original markup is kept here.
interface HTMLOpen {
  matches: number[];
  hidden: boolean;
  removeEnd: boolean;
  rename?: string;
  callback?: HTMLCallback<EndTag>;
  append: HTMLPiece[];
  after: HTMLPiece[];
}

const _htmlRewrite = (rules: HTMLRule[]) => {
  const stack: HTMLOpen[] = [];
  const active = rules.map(() => 0);
  const hasText = rules.some(rule => rule.handler.text);
  const hasComments = rules.some(rule => rule.handler.comments);
  const documents: HTMLDocumentHandlers[] = [];
  for (const rule of rules) if (rule.selector === null) documents.push(rule.handler);
  const hidden = () => stack.length > 0 && stack[stack.length - 1].hidden;
  const pop = () => {
    const frame = stack.pop();
    if (!frame) throw new Error("Unbalanced HTMLRewriter events");
    for (const index of frame.matches) active[index]--;
    return frame;
  };

  const start = async (event: Extract<HTMLEvent, ["open", ...unknown[]]>): Promise<HTMLPiece[]> => {
    const [, raw, skip, paired, matches, spelling, attrs, slash, uri] = event;
    for (let i = 0; i < skip; i++) pop();
    const suppressed = hidden();
    const frame: HTMLOpen = { matches, hidden: suppressed, removeEnd: false, append: [], after: [] };
    if (paired) {
      stack.push(frame);
      for (const index of matches) active[index]++;
    }
    if (!matches.length) return suppressed ? [] : [raw];

    const edit = new _HTMLEdit();
    edit.removed = suppressed;
    let changed = false;
    let keep = false;
    const prepend: HTMLPiece[] = [];
    const find = (name: string) => attrs.findIndex(a => a[0] === String(name).toLowerCase());
    const element: Element = {
      ..._htmlNode<Element>(edit),
      get removed() { edit.check(); return edit.removed; },
      get tagName() { edit.check(); return (frame.rename ?? spelling).toLowerCase(); },
      set tagName(value) { edit.check(); frame.rename = _htmlName(value, true); changed = true; },
      get namespaceURI() { edit.check(); return uri; },
      get attributes() { edit.check(); return attrs.map<[string, string]>(a => [a[0], a[1]])[Symbol.iterator](); },
      getAttribute(name) { edit.check(); return attrs[find(name)]?.[1] ?? null; },
      hasAttribute(name) { edit.check(); return find(name) !== -1; },
      setAttribute(name, value) {
        edit.check();
        const key = _htmlName(name, false).toLowerCase();
        const index = find(key);
        const original = index === -1 ? key : attrs[index][3];
        const text = String(value);
        attrs[index === -1 ? attrs.length : index] = [key, text, original + '="' + text.replaceAll('"', "&quot;") + '"', original];
        changed = true;
        return this;
      },
      removeAttribute(name) {
        edit.check();
        const index = find(name);
        if (index !== -1) { attrs.splice(index, 1); changed = true; }
        return this;
      },
      prepend(content, options) { edit.check(); if (paired) prepend.push(_htmlContent(content, options)); return this; },
      append(content, options) { edit.check(); if (paired) frame.append.push(_htmlContent(content, options)); return this; },
      setInnerContent(content, options) {
        edit.check();
        if (paired) {
          frame.hidden = true;
          frame.append = [];
          prepend.length = 0;
          prepend.push(_htmlContent(content, options));
        }
        return this;
      },
      removeAndKeepContent() { edit.check(); edit.removed = keep = true; edit.replacement = ""; return this; },
      onEndTag(callback) {
        edit.check();
        if (!paired) throw new TypeError("Parser error: No end tag.");
        frame.callback = callback;
      },
    };
    try {
      for (const index of matches) {
        const rule = rules[index];
        if (rule.selector !== null) {
          const result = rule.handler.element?.(element);
          if (result) await result;
        }
      }
    } finally { edit.valid = false; }
    if (suppressed) return [];
    frame.removeEnd = edit.removed;
    if (edit.removed && !keep) { frame.hidden = true; frame.append = []; prepend.length = 0; }
    const expand = slash && (prepend.length > 0 || frame.append.length > 0);
    const tag = changed || expand ? "<" + (frame.rename ?? spelling) + attrs.map(a => " " + a[2]).join("") + (slash && !expand ? " />" : ">") : raw;
    frame.after = edit.after.reverse();
    return [...edit.before, edit.removed ? edit.replacement : tag, ...prepend.reverse(), ...(paired ? [] : frame.after)];
  };

  const end = async (raw: string, skip: number, name: string): Promise<HTMLPiece[]> => {
    for (let i = 0; i < skip; i++) pop();
    const frame = pop();
    const edit = new _HTMLEdit();
    edit.removed = frame.removeEnd;
    if (frame.callback) {
      const tag: EndTag = {
        ..._htmlEdits<EndTag>(edit),
        get name() { edit.check(); return (frame.rename ?? name).toLowerCase(); },
        set name(value) { edit.check(); frame.rename = _htmlName(value, true); },
      };
      try { await frame.callback(tag); } finally { edit.valid = false; }
    }
    if (hidden()) return [];
    return [...frame.append, ...edit.output(frame.rename ? "</" + frame.rename + ">" : raw), ...frame.after];
  };

  // A scoped handler fires once even if multiple ancestors match. Document
  // handlers always see the same token after the scoped handlers.
  const content = async (event: ["text", string, boolean] | ["comment", string, string]): Promise<HTMLPiece[]> => {
    if (event[0] === "text" ? !hasText : !hasComments) return hidden() ? [] : [event[1]];
    const edit = new _HTMLEdit();
    edit.removed = hidden();
    let raw = event[1];
    let invoke: (handler: HTMLHandlers) => void | Promise<void>;
    if (event[0] === "text") {
      const token: TextChunk = {
        ..._htmlNode<TextChunk>(edit),
        get removed() { edit.check(); return edit.removed; },
        get text() { edit.check(); return event[1]; },
        get lastInTextNode() { edit.check(); return event[2]; },
      };
      invoke = handler => handler.text?.(token);
    } else {
      let text = event[2];
      const token: Comment = {
        ..._htmlNode<Comment>(edit),
        get removed() { edit.check(); return edit.removed; },
        get text() { edit.check(); return text; },
        set text(value) {
          edit.check();
          const next = String(value);
          if (next.includes("-->")) throw new TypeError("Parser error: Comment text shouldn't contain a comment-closing sequence.");
          text = next;
          raw = "<!--" + text + "-->";
        },
      };
      invoke = handler => handler.comments?.(token);
    }
    try {
      for (let i = 0; i < rules.length; i++) {
        if (active[i]) { const result = invoke(rules[i].handler); if (result) await result; }
      }
      for (const handler of documents) { const result = invoke(handler); if (result) await result; }
    } finally { edit.valid = false; }
    return hidden() ? [] : edit.output(raw);
  };

  const token = async (event: HTMLEvent): Promise<HTMLPiece[]> => {
    switch (event[0]) {
      case "open": return start(event);
      case "close": return end(event[1], event[2], event[3]);
      case "raw": return hidden() ? [] : [event[1]];
      case "text": case "comment": return content(event);
      case "doctype": {
        const edit = new _HTMLEdit();
        const doc: Doctype = {
          get name() { edit.check(); return event[2]; },
          get publicId() { edit.check(); return event[3]; },
          get systemId() { edit.check(); return event[4]; },
        };
        try {
          for (const handler of documents) if (handler.doctype) await handler.doctype(doc);
        } finally { edit.valid = false; }
        return hidden() ? [] : [event[1]];
      }
    }
  };
  const finish = async (): Promise<HTMLPiece[]> => {
    const edit = new _HTMLEdit();
    const last: DocumentEnd = {
      append(content, options) { edit.check(); edit.before.push(_htmlContent(content, options)); return this; },
    };
    try {
      for (const handler of documents) if (handler.end) await handler.end(last);
    } finally { edit.valid = false; }
    return edit.before;
  };
  return { token, finish };
};

// Open the native slot on demand. A stream that is never read holds no
// parser. The VM must stay resident between the first pull and close.
const _htmlStream = (body: Exclude<BodyData, null>, rules: HTMLRule[]): ReadableStream => {
  const rewrite = _htmlRewrite(rules);
  const source = body instanceof ReadableStream ? body.getReader() : null;
  let input = body instanceof Uint8Array ? body : new Uint8Array(0);
  let offset = 0;
  let position = 0;
  let id: number | null = null;
  let events: HTMLEvent[] = [];
  let index = 0;
  let pieces: HTMLPiece[] = [];
  let inserted: ReadableStreamDefaultReader | null = null;
  let decoder: TextDecoder | null = null;
  let eof = false;
  let ended = false;
  let closed = false;

  const release = () => {
    if (id !== null) {
      __blade_html(null, "close", id);
      id = null;
      __bless_hold(false);
    }
    closed = true;
  };
  const cancel = async (reason: unknown) => {
    if (closed) return;
    release();
    await Promise.all([source?.cancel(reason), inserted?.cancel(reason)]);
  };
  const read = async () => {
    if (source) {
      const next = await source.read();
      if (next.done) eof = true;
      else input = _chunkBytes(next.value);
    } else if (typeof body === "string" && position < body.length) {
      let end = Math.min(body.length, position + 16384);
      const last = body.charCodeAt(end - 1);
      if (end < body.length && last >= 0xd800 && last <= 0xdbff) end--;
      input = _utf8(body.slice(position, end));
      position = end;
    } else eof = true;
    offset = 0;
  };

  return new ReadableStream({
    type: "bytes",
    async pull(controller) {
      try {
        if (id === null) {
          const handle = __blade_html(null, "open", rules.map(rule => rule.selector));
          if (typeof handle !== "number") throw new TypeError(handle ?? "HTMLRewriter could not open");
          id = handle;
          __bless_hold(true);
        }
        while (!closed) {
          if (inserted) {
            const next = await inserted.read();
            if (closed) return;
            let data: Uint8Array;
            if (next.done) {
              inserted.releaseLock();
              inserted = null;
              data = _utf8(decoder ? _htmlEscape(decoder.decode()) : "");
            } else {
              const chunk = _chunkBytes(next.value);
              data = decoder ? _utf8(_htmlEscape(decoder.decode(chunk, { stream: true }))) : chunk;
            }
            if (data.length) { controller.enqueue(data); return; }
          } else if (pieces.length) {
            const piece = pieces.shift();
            if (typeof piece === "string") {
              if (piece.length) { controller.enqueue(_utf8(piece)); return; }
            } else if (piece) {
              inserted = piece.stream.getReader();
              decoder = piece.html ? null : new TextDecoder();
            }
          } else if (index < events.length) {
            pieces = await rewrite.token(events[index++]);
          } else if (ended) {
            release();
            _closeBytes(controller);
          } else if (eof) {
            ended = true;
            pieces = await rewrite.finish();
          } else {
            if (offset >= input.length) await read();
            if (closed) return;
            if (!eof && !input.length) continue;
            const chunk = eof ? null : input.subarray(offset, offset + 16384);
            const batch = __blade_html(chunk, eof ? "finish" : "push", id);
            if (typeof batch === "string") throw new TypeError(batch);
            offset += batch[0];
            events = batch[1];
            index = 0;
          }
        }
      } catch (error) {
        cancel(error).catch(() => {});
        throw error;
      }
    },
    cancel,
  });
};

class HTMLRewriter {
  #rules: HTMLRule[] = [];
  on(selector: string, handler: HTMLElementHandlers): this {
    const source = String(selector);
    if (source.length > 4096) throw new TypeError("HTMLRewriter resource limit exceeded.");
    const result = __blade_html(null, "check", [...this.#rules.map(rule => rule.selector), source]);
    if (typeof result === "string") throw new TypeError(result);
    this.#rules.push({ selector: source, handler });
    return this;
  }
  onDocument(handler: HTMLDocumentHandlers): this {
    if (this.#rules.length >= 64) throw new TypeError("HTMLRewriter resource limit exceeded.");
    this.#rules.push({ selector: null, handler });
    return this;
  }
  transform(response: Response): Response {
    const type = response.headers.get("content-type") ?? "";
    const charset = /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(type)?.[1];
    if (charset && !/^utf-?8$/i.test(charset)) {
      if (/^utf-?16(le|be)?$/i.test(charset)) throw new TypeError("Parser error: Expected ASCII-compatible encoding.");
      try { new TextDecoder(charset); }
      catch { throw new TypeError("Parser error: Unknown character encoding has been provided."); }
    }
    const body = _takeBody(response);
    const output = new Response(body === null ? null : _htmlStream(body, this.#rules.slice()), response);
    output.headers.delete("content-length");
    return output;
  }
}
_setTag(HTMLRewriter.prototype, "HTMLRewriter");
