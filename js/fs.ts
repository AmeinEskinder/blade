// The invocation owns its directory until the handler, its response body and waitUntil finish.
// Async context carries it across turns, including when two requests share a VM.
class FsScope {
  refs = 1;
  dispose?: () => void;
  release(): void {
    if (--this.refs === 0) this.dispose?.();
  }
}

interface FsHost {
  current(): FsScope;
  bundle(): Map<string, string>;
}

const _fsKey = {};
let _fsHost: FsHost | undefined;
const _makeFsHost = (modules: Record<string, ModuleFactory>, separate: boolean): FsHost => {
  const startup = new FsScope();
  return {
    current() {
      const ctx = __ps_async_ctx_get() as unknown[] | undefined;
      return ctx?.[0] === _fsKey ? ctx[1] as FsScope : startup;
    },
    // Only the app's linked JavaScript, never the runtime, config, or a host path.
    bundle() {
      const files = new Map<string, string>();
      for (const [name, factory] of Object.entries(modules)) {
        if (typeof factory === "function" && !name.startsWith("node:")) files.set(name, factory.toString());
      }
      return separate ? files : new Map([["index.js", [...files.values()].join("\n")]]);
    },
  };
};

const _holdFiles = <T>(work: Promise<T>): Promise<T> => {
  const scope = _fsHost?.current();
  if (!scope?.refs) return work;
  scope.refs++;
  return work.finally(() => scope.release());
};
