// What `env` holds, by the `type` that cell/app.blood gives each binding. `value` is its entry in
// wrangler.json, or the variable itself.
const _BINDINGS = {
  var: (value) => value,
  object({ class_name }) {
    const Class = _app[class_name];
    if (typeof Class !== "function" || !(Class.prototype instanceof DurableObject)) {
      throw new Error("The main module does not export a Durable Object class " + class_name);
    }
    return _makeNamespace(class_name, Class);
  },
};

// Events the built-in objects send to the worker, by method: `(handlers, ...args) => result`.
const _WORKER_EVENTS = {};
