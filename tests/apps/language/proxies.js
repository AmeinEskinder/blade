// Proxy: each of the 13 traps, the no-trap default, the invariants, revocation,
// proxies of functions and arrays, and the npm patterns that need them.
export const checks = {
  "Reflect.defineProperty refused is false": () => {
    const fixed = Object.defineProperty({}, "a", { value: 1 });
    const closed = Object.preventExtensions({});
    return Reflect.defineProperty(fixed, "a", { value: 2 }) === false && Reflect.defineProperty(fixed, "a", { value: 1 }) === true
      && Reflect.defineProperty(closed, "b", { value: 1 }) === false && Reflect.defineProperty(Object.freeze([1]), "0", { value: 2 }) === false;
  },
  "defineProperty through a proxy refused throws": () => {
    const p = new Proxy(Object.freeze({ a: 1 }), {});
    try { Object.defineProperty(p, "a", { value: 2 }); } catch (e) { return e instanceof TypeError && Reflect.defineProperty(p, "a", { value: 2 }) === false; }
    return false;
  },
  "get trap": () => new Proxy({ a: 1 }, { get: (t, k) => k === "a" ? 42 : t[k] }).a === 42,
  "get forwards": () => new Proxy({ a: 1 }, {}).a === 1,
  "get trap throws": () => {
    try {
      new Proxy({}, { get: () => { throw new Error("boom"); } }).a;
    } catch (e) { return e.message === "boom"; }
    return false;
  },
  "get invariant frozen": () => {
    const t = {};
    Object.defineProperty(t, "a", { value: 1, configurable: false, writable: false });
    try {
      new Proxy(t, { get: () => 2 }).a;
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "get invariant getter": () => {
    const t = {};
    Object.defineProperty(t, "a", { get: undefined, configurable: false });
    try {
      new Proxy(t, { get: () => 1 }).a;
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "set trap": () => {
    let seen = null;
    const p = new Proxy({}, { set: (t, k, v) => { seen = [k, v]; return true; } });
    p.x = 5;
    return seen[0] === "x" && seen[1] === 5;
  },
  "set forwards": () => {
    const p = new Proxy({}, {});
    p.x = 3;
    return p.x === 3;
  },
  "set false throws": () => {
    try {
      new Proxy({}, { set: () => false }).x = 1;
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "set invariant frozen": () => {
    const t = {};
    Object.defineProperty(t, "a", { value: 1, writable: false, configurable: false });
    try {
      new Proxy(t, { set: () => true }).a = 2;
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "set invariant setter": () => {
    const t = {};
    Object.defineProperty(t, "a", { set: undefined, configurable: false });
    try {
      new Proxy(t, { set: () => true }).a = 2;
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "has trap": () => ("a" in new Proxy({}, { has: (t, k) => k === "a" })),
  "has forwards": () => ("a" in new Proxy({ a: 1 }, {})),
  "has invariant": () => {
    const t = {};
    Object.defineProperty(t, "a", { value: 1, configurable: false });
    try {
      "a" in new Proxy(t, { has: () => false });
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "deleteProperty": () => {
    const p = new Proxy({ a: 1 }, {});
    return delete p.a === true && !("a" in p);
  },
  "deleteProperty trap false": () => {
    const p = new Proxy({}, { deleteProperty: () => false });
    if (Reflect.deleteProperty(p, "a") !== false) return false;
    try { delete p.a; } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "deleteProperty invariant": () => {
    const t = {};
    Object.defineProperty(t, "a", { value: 1, configurable: false });
    try {
      delete new Proxy(t, {}).a;
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "ownKeys trap": () => Object.keys(new Proxy({}, {
    ownKeys: () => ["b", "a"],
    getOwnPropertyDescriptor: (t, k) => ({ enumerable: true, configurable: true }),
  })).join() === "b,a",
  "ownKeys forwards": () => Reflect.ownKeys(new Proxy({ a: 1, b: 2 }, {})).join() === "a,b",
  "ownKeys invariant": () => {
    const t = {};
    Object.defineProperty(t, "a", { value: 1, configurable: false });
    try {
      Object.keys(new Proxy(t, {
        ownKeys: () => [],
        getOwnPropertyDescriptor: () => undefined,
      }));
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "getOwnPropertyDescriptor": () => Object.getOwnPropertyDescriptor(new Proxy({ a: 5 }, {}), "a").value === 5,
  "getOwnPropertyDescriptor trap": () => {
    const p = new Proxy({}, { getOwnPropertyDescriptor: () => ({ value: 9, enumerable: true, configurable: true }) });
    return Object.getOwnPropertyDescriptor(p, "x").value === 9;
  },
  "getOwnPropertyDescriptor invariant": () => {
    const t = {};
    Object.defineProperty(t, "a", { value: 1, configurable: false });
    try {
      Object.getOwnPropertyDescriptor(new Proxy(t, { getOwnPropertyDescriptor: () => undefined }), "a");
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "defineProperty trap": () => {
    let seen = null;
    const p = new Proxy({}, { defineProperty: (t, k, d) => { seen = k; return true; } });
    Object.defineProperty(p, "z", { value: 1 });
    return seen === "z" && p.z === undefined;
  },
  "defineProperty forwards": () => {
    const p = new Proxy({}, {});
    Object.defineProperty(p, "d", { value: 7, enumerable: true, configurable: true });
    return p.d === 7;
  },
  "defineProperty invariant": () => {
    const t = Object.preventExtensions({});
    try {
      Object.defineProperty(new Proxy(t, {}), "x", { value: 1 });
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "getPrototypeOf": () => Object.getPrototypeOf(new Proxy({}, {})) === Object.prototype,
  "getPrototypeOf trap": () => {
    const q = { a: 1 };
    return Object.getPrototypeOf(new Proxy({}, { getPrototypeOf: () => q })) === q;
  },
  "getPrototypeOf invariant": () => {
    const t = Object.preventExtensions({});
    try {
      Object.getPrototypeOf(new Proxy(t, { getPrototypeOf: () => [] }));
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "setPrototypeOf": () => {
    const p = new Proxy({}, {});
    const q = { a: 1 };
    Object.setPrototypeOf(p, q);
    return Object.getPrototypeOf(p) === q;
  },
  "setPrototypeOf invariant": () => {
    const t = Object.preventExtensions({});
    const p = new Proxy(t, { setPrototypeOf: () => true });
    try {
      Object.setPrototypeOf(p, []);
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "isExtensible": () => Object.isExtensible(new Proxy({}, {})) === true,
  "isExtensible invariant": () => {
    const t = Object.preventExtensions({});
    try {
      Object.isExtensible(new Proxy(t, { isExtensible: () => true }));
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "preventExtensions": () => {
    const p = new Proxy({}, {});
    Object.preventExtensions(p);
    return Object.isExtensible(p) === false;
  },
  "apply trap": () => new Proxy(function () {}, { apply: () => 99 })() === 99,
  "apply forwards": () => new Proxy((x) => x * 2, {})(21) === 42,
  "apply on non-function throws": () => {
    try {
      new Proxy({}, {})();
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "construct trap": () => {
    const P = new Proxy(class {}, { construct: () => ({ custom: true }) });
    return new P().custom === true;
  },
  "construct forwards": () => {
    class C {
      constructor() {
        this.x = 5;
      }
    }
    return new (new Proxy(C, {}))().x === 5;
  },
  "construct non-constructor throws": () => {
    try {
      new (new Proxy({}, {}))();
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "typeof function proxy": () => typeof new Proxy(function () {}, {}) === "function",
  "typeof object proxy": () => typeof new Proxy({}, {}) === "object",
  "proxy of proxy": () => new Proxy(new Proxy({ a: 1 }, {}), {}).a === 1,
  "instanceof array": () => new Proxy([], {}) instanceof Array,
  "instanceof Function": () => new Proxy(function () {}, {}) instanceof Function,
  "instanceof through proxy proto": () => {
    class C {}
    const mid = new Proxy({}, {});
    Object.setPrototypeOf(mid, C.prototype);
    const o = {};
    Object.setPrototypeOf(o, mid);
    return o instanceof C;
  },
  "instanceof trap proto": () => {
    class C {}
    const o = {};
    Object.setPrototypeOf(o, new Proxy({}, { getPrototypeOf: () => C.prototype }));
    return o instanceof C;
  },
  "Array.isArray": () => Array.isArray(new Proxy([1], {})) === true,
  "array map": () => new Proxy([1, 2, 3], {}).map((x) => x * 2).join() === "2,4,6",
  "array push": () => {
    const p = new Proxy([1], {});
    return p.push(2) === 2 && p.length === 2 && p[1] === 2;
  },
  "array spread": () => [...new Proxy([1, 2], {})].join() === "1,2",
  "array JSON": () => JSON.stringify(new Proxy([1, 2], {})) === "[1,2]",
  "proxy as prototype": () => {
    const p = new Proxy({}, { get: (t, k) => k === "x" ? 10 : undefined });
    return Object.create(p).x === 10;
  },
  "proto method through proxy": () => {
    const proto = new Proxy({ greet() { return "hi"; } }, {});
    return Object.create(proto).greet() === "hi";
  },
  "for-in order": () => {
    const p = new Proxy({}, {
      ownKeys: () => ["b", "a"],
      getOwnPropertyDescriptor: (t, k) => ({ enumerable: true, configurable: true }),
    });
    let s = "";
    for (const k in p) s += k;
    return s === "ba";
  },
  "long chain": () => {
    let o = { a: 1 };
    for (let i = 0; i < 20000; i++) o = new Proxy(o, {});
    try {
      o.a;
    } catch (e) { return e instanceof RangeError; }
    return false;
  },
  "mutating trap": () => {
    const t = { a: 1, b: 2 };
    const p = new Proxy(t, { ownKeys: (tt) => { delete tt.a; return ["b"]; } });
    return Object.keys(p).join() === "b" && !("a" in t);
  },
  "Object.assign from proxy": () => Object.assign({}, new Proxy({ a: 1 }, { get: (t, k) => 5 })).a === 5,
  "spread from proxy": () => ({ ...new Proxy({ a: 1 }, {}) }).a === 1,
  "rest from proxy": () => {
    const { ...rest } = new Proxy({ a: 1, b: 2 }, {});
    return rest.b === 2;
  },
  "destructure proxy": () => {
    const { a } = new Proxy({ a: 9 }, {});
    return a === 9;
  },
  "JSON through get": () => JSON.stringify(new Proxy({ a: 1 }, { get: (t, k) => k === "a" ? 2 : t[k] })) === '{"a":2}',
  "toString proxy of array": () => Object.prototype.toString.call(new Proxy([], {})) === "[object Array]",
  "hasOwn": () => Object.hasOwn(new Proxy({ a: 1 }, {}), "a") === true,
  "propertyIsEnumerable trap": () => {
    const p = new Proxy({ a: 1 }, { getOwnPropertyDescriptor: () => ({ enumerable: false, configurable: true }) });
    return Object.prototype.propertyIsEnumerable.call(p, "a") === false;
  },
  "Object.values trap": () => Object.values(new Proxy({ a: 1 }, { get: () => 2 })).join() === "2",
  "Object.entries trap": () => {
    const e = Object.entries(new Proxy({ a: 1 }, { get: () => 2 }));
    return e.length === 1 && e[0][0] === "a" && e[0][1] === 2;
  },
  "getOwnPropertyNames trap": () => Object.getOwnPropertyNames(new Proxy({}, { ownKeys: () => ["a"] })).join() === "a",
  "revocable": () => {
    const { proxy, revoke } = Proxy.revocable({ a: 1 }, {});
    if (proxy.a !== 1) return false;
    revoke();
    try {
      proxy.a;
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "revocable set throws": () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    try {
      proxy.x = 1;
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "Proxy target must be object": () => {
    try {
      new Proxy(1, {});
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "Proxy handler must be object": () => {
    try {
      new Proxy({}, null);
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "Proxy needs new": () => {
    try {
      Proxy({}, {});
    } catch (e) { return e instanceof TypeError; }
    return false;
  },
  "Reflect.get": () => Reflect.get({ a: 1 }, "a") === 1,
  "Reflect.get receiver": () => {
    let seen = null;
    const recv = {};
    const p = new Proxy({}, { get: (t, k, r) => { seen = r; return 7; } });
    return Reflect.get(p, "x", recv) === 7 && seen === recv;
  },
  "Reflect.set receiver": () => {
    let seen = null;
    const recv = {};
    const p = new Proxy({}, { set: (t, k, v, r) => { seen = r; return true; } });
    return Reflect.set(p, "x", 1, recv) === true && seen === recv;
  },
  "Reflect.set": () => {
    const p = new Proxy({}, {});
    return Reflect.set(p, "x", 1) === true && p.x === 1;
  },
  "Reflect.has": () => Reflect.has(new Proxy({ a: 1 }, {}), "a") === true,
  "Reflect.deleteProperty": () => {
    const p = new Proxy({ a: 1 }, {});
    return Reflect.deleteProperty(p, "a") === true && !("a" in p);
  },
  "Reflect.ownKeys": () => Reflect.ownKeys(new Proxy({}, { ownKeys: () => ["x"] })).join() === "x",
  "Reflect.getOwnPropertyDescriptor": () => Reflect.getOwnPropertyDescriptor(new Proxy({ a: 4 }, {}), "a").value === 4,
  "Reflect.defineProperty": () => {
    const p = new Proxy({}, {});
    return Reflect.defineProperty(p, "x", { value: 3, configurable: true }) === true && p.x === 3;
  },
  "Reflect.defineProperty false": () => Reflect.defineProperty(new Proxy(Object.preventExtensions({}), {}), "x", { value: 1 }) === false,
  "Reflect.getPrototypeOf": () => Reflect.getPrototypeOf(new Proxy({}, {})) === Object.prototype,
  "Reflect.setPrototypeOf": () => {
    const p = new Proxy({}, {});
    const q = {};
    return Reflect.setPrototypeOf(p, q) && Object.getPrototypeOf(p) === q;
  },
  "Reflect.isExtensible": () => Reflect.isExtensible(new Proxy({}, {})) === true,
  "Reflect.preventExtensions": () => {
    const p = new Proxy({}, {});
    return Reflect.preventExtensions(p) === true && Reflect.isExtensible(p) === false;
  },
  "Reflect.apply": () => Reflect.apply(new Proxy((a, b) => a + b, {}), null, [2, 3]) === 5,
  "Reflect.construct": () => {
    class C {
      constructor() {
        this.x = 1;
      }
    }
    return Reflect.construct(C, []).x === 1;
  },
  "Reflect.construct newTarget": () => {
    class C {
      constructor() {
        this.x = 1;
      }
    }
    class N {}
    const o = Reflect.construct(C, [], N);
    return o.x === 1 && Object.getPrototypeOf(o) === N.prototype;
  },
  "drizzle alias": () => {
    const row = { id: 1, name: "a" };
    const aliased = new Proxy(row, { get: (t, k) => ({ column: k, table: "u" }) });
    const c = aliased.id;
    const d = aliased.name;
    return c.column === "id" && c.table === "u" && d.column === "name";
  },
  "itty-router": () => {
    const router = new Proxy({}, { get: (_, prop) => (...args) => [prop, ...args] });
    const r = router.get("/x");
    return r[0] === "get" && r[1] === "/x";
  },
};
export const kept = {
  "forwarding": { make: () => new Proxy({ a: 1 }, {}), test: (v) => v.a === 1 },
  "closure state": {
    make: () => {
      let n = 0;
      return new Proxy({ n: 0 }, { get: (t, k) => { n += 1; return n; } });
    },
    test: (v) => {
      const a = v.a;
      return typeof a === "number" && v.b === a + 1;
    },
  },
  "revoked kept": {
    make: () => {
      const r = Proxy.revocable({ a: 1 }, {});
      r.revoke();
      return { p: r.proxy };
    },
    test: (v) => {
      try {
        v.p.a;
      } catch (e) { return e instanceof TypeError; }
      return false;
    },
  },
};
