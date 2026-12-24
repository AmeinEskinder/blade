// The classes of Node that work without `new`, and that old code extends with `Name.call(this)`.
type Constructor = new (...args: never[]) => object;

/// `made` as such a function: `call` is what happens without `new`. Its methods can be listed, as Node's are: some
/// packages copy them.
export const callable = <T extends Constructor>(made: T, name: string, call: (self: unknown, args: unknown[]) => unknown): T => {
  const wrapper = function (this: unknown, ...args: unknown[]): unknown {
    const target: unknown = new.target;
    if (target === undefined) return call(this, args);
    return Reflect.construct(made, args as never[], (target === wrapper ? made : target) as T);
  } as unknown as T;
  Object.setPrototypeOf(wrapper, Object.getPrototypeOf(made));
  for (const key of Object.getOwnPropertyNames(made)) {
    if (key === "length" || key === "name" || key === "prototype") continue;
    (wrapper as unknown as Record<string, unknown>)[key] = (made as unknown as Record<string, unknown>)[key];
  }
  for (const key of Object.getOwnPropertyNames(made.prototype)) {
    if (key !== "constructor") Object.defineProperty(made.prototype, key, { enumerable: true });
  }
  Object.defineProperty(wrapper, "name", { value: name });
  Object.defineProperty(wrapper, "prototype", { value: made.prototype });
  Object.defineProperty(made.prototype, "constructor", { value: wrapper, writable: true, configurable: true });
  return wrapper;
};
