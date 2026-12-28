// The subset of `node:async_hooks` the runtime provides: `AsyncLocalStorage` and
// `AsyncResource`, as workerd has them (which follows Node.js, except that `enterWith()`
// and `disable()` throw "not implemented").
//
// The VM keeps the current context as one value (`__ps_async_ctx_get` reads it,
// `__ps_async_ctx_swap` replaces it answering the previous one). A context is an array
// of `[storage, store]` pairs, the innermost last; `undefined` is the empty context. Every
// asynchronous queue in the VM saves the current value when work is queued and restores it
// around the run, so whatever each class below builds from these two natives follows the
// program across awaits, timers, combinators, streams and host answers. The natives are
// captured here and never exposed otherwise: programs reach the context only through
// these classes.

// The id the next storage takes in a context array. Contexts only ever name live classes,
// so a counter that never reuses an id is also never exhausted by one program.
let _alsNext = 1;

type AsyncContext = unknown[] | undefined;
type AnyFn = (...args: unknown[]) => unknown;

// The live instances of each class: constructing through the class (or a subclass, which
// runs the base constructor) registers, so the receiver checks below answer the way
// workerd's private fields do.
const _alsStorages = new WeakSet<object>();
const _alsResources = new WeakSet<object>();

// A bound callback may have been created at module scope or in another request.
// Capture only the user context. The state of the event belongs to who calls it.
const _userContext = (): AsyncContext => {
  const ctx = __ps_async_ctx_get() as AsyncContext;
  return ctx?.[0] === _EVENT ? ctx.slice(2) : ctx;
};

// Runs `fn` with the context `ctx` installed, putting back the old one afterwards.
const _alsIn = (ctx: AsyncContext, fn: AnyFn, thisArg: unknown, args: unknown[]): unknown => {
  const current = __ps_async_ctx_get() as AsyncContext;
  const prev = __ps_async_ctx_swap(current?.[0] === _EVENT ? [_EVENT, current[1], ...(ctx ?? [])] : ctx);
  try {
    return Reflect.apply(fn, thisArg, args);
  } finally {
    __ps_async_ctx_swap(prev);
  }
};

interface AsyncLocalStorageOptions {
  defaultValue?: unknown;
  name?: unknown;
}

class AsyncLocalStorage {
  declare _alsId: number;
  declare _alsDefault: unknown;
  declare _alsName: string;
  constructor(options?: AsyncLocalStorageOptions | null) {
    let defaultValue: unknown = undefined;
    let name = "";
    if (options != null) {
      if (typeof options !== "object" && typeof options !== "function") {
        throw new TypeError(
          "Failed to construct 'AsyncLocalStorage': parameter 1 is not of type 'AsyncLocalStorageOptions'.",
        );
      }
      // The struct check above left null out and anything but an object or function: its
      // fields read with plain property access from here on.
      const opts = options as AsyncLocalStorageOptions;
      defaultValue = opts.defaultValue;
      const maybeName = opts.name;
      if (maybeName !== undefined) name = `${maybeName as string}`;
    }
    this._alsId = _alsNext++;
    this._alsDefault = defaultValue;
    this._alsName = name;
    _alsStorages.add(this);
  }
  get name(): string {
    if (!_alsStorages.has(this)) throw new TypeError("Illegal invocation");
    return this._alsName;
  }
  getStore(): unknown {
    if (!_alsStorages.has(this)) throw new TypeError("Illegal invocation");
    const ctx = __ps_async_ctx_get() as AsyncContext;
    if (ctx === undefined) return this._alsDefault;
    for (let i = ctx.length - 2; i >= 0; i -= 2) {
      if (ctx[i] === this._alsId) return ctx[i + 1];
    }
    return this._alsDefault;
  }
  run(store: unknown, callback: AnyFn, ...args: unknown[]): unknown {
    if (!_alsStorages.has(this)) throw new TypeError("Illegal invocation");
    if (arguments.length === 0) {
      throw new TypeError("Failed to execute 'run' on 'AsyncLocalStorage': parameter 1 is not of type 'Value'.");
    }
    if (typeof callback !== "function") {
      throw new TypeError("Failed to execute 'run' on 'AsyncLocalStorage': parameter 2 is not of type 'function'.");
    }
    const cur = _userContext();
    const next: unknown[] = cur === undefined ? [this._alsId, store] : [...cur, this._alsId, store];
    return _alsIn(next, callback, globalThis, args);
  }
  // Node.js runs the callback outside of any context. Without `enterWith()` and `disable()`,
  // a frame that holds undefined under the key does the same, and propagates the same way.
  exit(callback: AnyFn, ...args: unknown[]): unknown {
    if (!_alsStorages.has(this)) throw new TypeError("Illegal invocation");
    if (typeof callback !== "function") {
      throw new TypeError("Failed to execute 'exit' on 'AsyncLocalStorage': parameter 1 is not of type 'function'.");
    }
    const cur = _userContext();
    const next: unknown[] = cur === undefined ? [this._alsId, undefined] : [...cur, this._alsId, undefined];
    return _alsIn(next, callback, globalThis, args);
  }
  enterWith(_store: unknown): never {
    if (!_alsStorages.has(this)) throw new TypeError("Illegal invocation");
    if (arguments.length === 0) {
      throw new TypeError(
        "Failed to execute 'enterWith' on 'AsyncLocalStorage': parameter 1 is not of type 'Value'.",
      );
    }
    throw new Error("asyncLocalStorage.enterWith() is not implemented");
  }
  disable(): never {
    if (!_alsStorages.has(this)) throw new TypeError("Illegal invocation");
    throw new Error("asyncLocalStorage.disable() is not implemented");
  }
  static bind(fn: AnyFn): AnyFn {
    if (typeof fn !== "function") {
      throw new TypeError("Failed to execute 'bind' on 'AsyncLocalStorage': parameter 1 is not of type 'Function'.");
    }
    const captured = _userContext();
    return function (this: unknown, ...args: unknown[]): unknown {
      return _alsIn(captured, fn, globalThis, args);
    };
  }
  static snapshot(): AnyFn {
    const captured = _userContext();
    return function (...args: unknown[]): unknown {
      const fn = args[0] as AnyFn;
      if (typeof fn !== "function") {
        throw new TypeError("The first argument must be a function");
      }
      return _alsIn(captured, fn, globalThis, args.slice(1));
    };
  }
}

// This scope follows the same continuations as user storage, independently of the
// event's lifetime and of the environment passed to the entrypoint.
const _envScope = new AsyncLocalStorage();

interface AsyncResourceOptions {
  triggerAsyncId?: unknown;
}

interface BoundWithResource extends AnyFn {
  asyncResource: unknown;
}

class AsyncResource {
  declare _alsCaptured: AsyncContext;
  // The type is converted to a string, as workerd does, and then not used.
  constructor(type?: unknown, options?: AsyncResourceOptions | null) {
    if (type !== undefined) `${type as string}`;
    if (options != null && (typeof options !== "object" && typeof options !== "function")) {
      throw new TypeError(
        "Failed to construct 'AsyncResource': parameter 2 is not of type 'Options'.",
      );
    }
    if (options != null && (options as AsyncResourceOptions).triggerAsyncId !== undefined) {
      throw new Error("The 'triggerAsyncId' field on 'Options' is not implemented.");
    }
    this._alsCaptured = _userContext();
    _alsResources.add(this);
  }
  static bind(fn: AnyFn, type?: unknown, thisArg?: unknown): AnyFn {
    if (typeof fn !== "function") {
      throw new TypeError("Failed to execute 'bind' on 'AsyncResource': parameter 1 is not of type 'Function'.");
    }
    if (type !== undefined) `${type as string}`;
    const resource = new AsyncResource(undefined, undefined);
    // The class's own bind, not whatever the prototype's bind has become.
    return AsyncResource.prototype.bind.call(resource, fn, thisArg);
  }
  bind(fn: AnyFn, thisArg?: unknown): AnyFn {
    if (!_alsResources.has(this)) throw new TypeError("Illegal invocation");
    if (typeof fn !== "function") {
      throw new TypeError("Failed to execute 'bind' on 'AsyncResource': parameter 1 is not of type 'function'.");
    }
    const captured = this._alsCaptured;
    const bound = (function (this: unknown, ...args: unknown[]): unknown {
      return _alsIn(captured, fn, thisArg === undefined ? globalThis : thisArg, args);
    }) as BoundWithResource;
    bound.asyncResource = this;
    return bound;
  }
  runInAsyncScope(fn: AnyFn, thisArg?: unknown, ...args: unknown[]): unknown {
    if (!_alsResources.has(this)) throw new TypeError("Illegal invocation");
    if (typeof fn !== "function") {
      throw new TypeError(
        "Failed to execute 'runInAsyncScope' on 'AsyncResource': parameter 1 is not of type 'function'.",
      );
    }
    return _alsIn(this._alsCaptured, fn, thisArg === undefined ? globalThis : thisArg, args);
  }
  asyncId(): number {
    if (!_alsResources.has(this)) throw new TypeError("Illegal invocation");
    return 0;
  }
  triggerAsyncId(): number {
    if (!_alsResources.has(this)) throw new TypeError("Illegal invocation");
    return 0;
  }
  emitDestroy(): undefined {
    if (!_alsResources.has(this)) throw new TypeError("Illegal invocation");
    return undefined;
  }
}

// What `node:async_hooks` has besides the two classes: workerd answers defaults here rather
// than breaking code that references them.
const _alsWrapProviders: Record<string, number> = {
  NONE: 0,
  PROMISE: 0,
};
class _alsHook {
  enable(): _alsHook {
    return this;
  }
  disable(): _alsHook {
    return this;
  }
}

interface AsyncHooksModule {
  AsyncLocalStorage: typeof AsyncLocalStorage;
  AsyncResource: typeof AsyncResource;
  asyncWrapProviders: Record<string, number>;
  createHook: () => _alsHook;
  executionAsyncId: () => number;
  executionAsyncResource: () => Record<string, string>;
  triggerAsyncId: () => number;
  default: AsyncHooksModule | null;
}

const _ASYNC_HOOKS_MODULE: AsyncHooksModule = {
  AsyncLocalStorage,
  AsyncResource,
  asyncWrapProviders: _alsWrapProviders,
  createHook: (): _alsHook => new _alsHook(),
  executionAsyncId: (): number => 0,
  executionAsyncResource: (): Record<string, string> => Object.create(null),
  triggerAsyncId: (): number => 0,
  default: null,
};
_ASYNC_HOOKS_MODULE.default = _ASYNC_HOOKS_MODULE;
