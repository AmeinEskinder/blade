// What `env` holds, by the `type` that cell/app.blood gives each binding. `value` is its entry in
// wrangler.json, or the variable itself.
const _exportedClass = (name: string): ObjectClass => {
  const Class = (_app as Record<string, unknown>)[name];
  if (typeof Class !== "function") throw new Error("The main module does not export a Durable Object class " + name);
  return Class as ObjectClass;
};

const _BINDINGS: Record<string, (value: never) => unknown> = {
  var: (value: unknown): unknown => value,
  object({ class_name }: { class_name: string }): unknown {
    // The program, and with it the class, loads after its environment.
    return _makeNamespace(class_name, () => _rpcNames(_exportedClass(class_name)));
  },
};

// Events the built-in objects send to the worker, by method: `(handlers, ...args) => result`.
type WorkerEventHandler = (target: unknown, ...args: unknown[]) => Promise<unknown>;
const _WORKER_EVENTS: Record<string, WorkerEventHandler> = {};
