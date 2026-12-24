// The checks that need no binding: they run here on BLADE and, through the small
// runner in /tmp/blade-next/node-context/, on Node 24 as the oracle. Each answers
// "ok" or what went wrong; `pure` takes the `node:async_hooks` module so the same
// file tests both runtimes.

const later = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

export async function pure(ah) {
  const { AsyncLocalStorage, AsyncResource } = ah;
  const results = {};
  const check = async (name, fn) => {
    try {
      const bad = await fn();
      results[name] = bad === null || bad === undefined ? "ok" : String(bad);
    } catch (e) {
      results[name] = String((e && e.stack) || e);
    }
  };
  const is = (what, got, want) =>
    JSON.stringify(got) === JSON.stringify(want) ? null : what + ": got " + JSON.stringify(got);

  await check("basics", async () => {
    const als = new AsyncLocalStorage();
    if (als.getStore() !== undefined) return "empty store is not undefined";
    const out = als.run("s", (a, b) => als.getStore() + ":" + a + ":" + b, "x", "y");
    if (out !== "s:x:y") return "run answers " + JSON.stringify(out);
    if (als.getStore() !== undefined) return "store leaked out of run";
    return als.run("a", () => als.run("b", () => als.getStore())) === "b" ? null : "nesting does not shadow";
  });

  await check("options", async () => {
    const d = new AsyncLocalStorage({ defaultValue: 42 });
    if (d.getStore() !== 42) return "no default value";
    if (d.run(undefined, () => d.getStore()) !== undefined) return "explicit undefined is not kept";
    if (d.exit(() => d.getStore()) !== undefined) return "exit answers the default";
    if (d.getStore() !== 42) return "exit leaked";
    if (new AsyncLocalStorage().name !== "") return "default name is not empty";
    if (new AsyncLocalStorage({ name: "req" }).name !== "req") return "name is not kept";
    if (new AsyncLocalStorage({ name: 7 }).name !== "7") return "numeric name is not a string";
    try {
      new AsyncLocalStorage({ name: Symbol("s") });
      return "symbol name was allowed";
    } catch (e) {
      if (!(e instanceof TypeError)) return "symbol name threw " + e;
    }
    try {
      new AsyncLocalStorage(42);
      return "numeric options were allowed";
    } catch (e) {
      if (!(e instanceof TypeError)) return "numeric options threw " + e;
    }
    return null;
  });

  await check("receivers", async () => {
    const als = new AsyncLocalStorage();
    const bad = (what, fn) => {
      try {
        fn();
      } catch (e) {
        return null;
      }
      return what + " was allowed";
    };
    return [
      bad("getStore on a plain object", () => AsyncLocalStorage.prototype.getStore.call({})),
      bad("run on a plain object", () => AsyncLocalStorage.prototype.run.call({}, "s", () => {})),
      bad("run without a callback", () => als.run("s")),
      bad("run with a non-function", () => als.run("s", 7)),
      bad("exit with a non-function", () => als.exit(7)),
      bad("name on a plain object", () => Object.getOwnPropertyDescriptor(AsyncLocalStorage.prototype, "name").get.call({})),
      bad("bind with a non-function", () => AsyncLocalStorage.bind(7)),
      bad("snapshot with a non-function", () => AsyncLocalStorage.snapshot()(7)),
      bad("AsyncResource.bind with a non-function", () => AsyncResource.bind(7)),
      bad("runInAsyncScope with a non-function", () => new AsyncResource("t").runInAsyncScope(7)),
    ].filter((x) => x !== null).join("; ") || null;
  });

  await check("exit", async () => {
    const als = new AsyncLocalStorage();
    const other = new AsyncLocalStorage();
    const out = als.run("a", () =>
      other.run("b", () => {
        const inside = als.exit((x) => [als.getStore(), other.getStore(), x], "arg");
        return [inside, als.getStore(), other.getStore()];
      }));
    return is("exit", out, [[undefined, "b", "arg"], "a", "b"]);
  });

  await check("bind", async () => {
    const als = new AsyncLocalStorage();
    let fn;
    als.run("held", () => {
      fn = AsyncLocalStorage.bind(() => als.getStore());
    });
    if (als.getStore() !== undefined) return "bind leaked";
    if (fn() !== "held") return "bound function lost the store";
    const snap = als.run("snap", () => AsyncLocalStorage.snapshot());
    if (snap((tag) => als.getStore() + ":" + tag, "t") !== "snap:t") return "snapshot lost the store";
    return null;
  });

  await check("resource", async () => {
    const als = new AsyncLocalStorage();
    const res = als.run("r", () => new AsyncResource("test"));
    if (!(res instanceof AsyncResource)) return "not an instance";
    const seen = res.runInAsyncScope(() => als.getStore());
    if (seen !== "r") return "runInAsyncScope lost the store";
    const withThis = res.runInAsyncScope(function () {
      return this && this.tag;
    }, { tag: "T" });
    if (withThis !== "T") return "thisArg is not honored";
    const bound = res.bind(() => als.getStore());
    if (typeof bound !== "function" || bound.asyncResource !== res) return "bind is not linked";
    const out = als.run("other", () => bound());
    if (out !== "r") return "bound function lost the store";
    const sbound = als.run("s", () => AsyncResource.bind(() => als.getStore(), "t"));
    if (als.run("other", () => sbound()) !== "s") return "static bind lost the store";
    return null;
  });

  await check("await", async () => {
    const als = new AsyncLocalStorage();
    return als.run("a", async () => {
      const v = await 1;
      const w = await Promise.resolve(2);
      const t = await { then: (resolve) => resolve(3) };
      const p = await later(1, 4);
      const store = als.getStore();
      return store === "a" && v === 1 && w === 2 && t === 3 && p === 4
        ? null
        : "saw " + JSON.stringify([store, v, w, t, p]);
    });
  });

  await check("handlers", async () => {
    const a = new AsyncLocalStorage();
    const b = new AsyncLocalStorage();
    const settledElsewhere = b.run("B", () => Promise.resolve(42));
    const out = await a.run("A", async () => {
      const sv = await settledElsewhere.then(() => a.getStore());
      const t = await Promise.resolve(1).then((x) => a.getStore() + x);
      const c = await Promise.reject("boom").catch((e) => a.getStore() + e);
      let f = "";
      await Promise.resolve(9).finally(() => {
        f = a.getStore();
      });
      const chained = await Promise.resolve(1).then((x) => x + 1).then((x) => a.getStore() + x);
      return [sv, t, c, f, chained, a.getStore()];
    });
    return is("handlers", out, ["A", "A1", "Aboom", "A", "A2", "A"]);
  });

  await check("combinators", async () => {
    const a = new AsyncLocalStorage();
    const b = new AsyncLocalStorage();
    const one = b.run("B", () => Promise.resolve(1));
    const two = b.run("B", () => Promise.resolve(2));
    const out = await a.run("A", async () => {
      const all = await Promise.all([one, two]).then((xs) => a.getStore() + xs.join(","));
      const settled = await Promise.allSettled([one, Promise.reject("x")]).then((xs) => a.getStore() + xs.length);
      const raced = await Promise.race([one, two]).then((x) => a.getStore() + x);
      const anyed = await Promise.any([Promise.reject("x"), two]).then((x) => a.getStore() + x);
      const tried = await Promise.try(() => a.getStore());
      return [all, settled, raced, anyed, tried];
    });
    return is("combinators", out, ["A1,2", "A2", "A1", "A2", "A"]);
  });

  await check("generators", async () => {
    const als = new AsyncLocalStorage();
    return als.run("g", async () => {
      async function* gen() {
        yield als.getStore();
        await "x";
        yield als.getStore() + 2;
      }
      const seen = [];
      for await (const v of gen()) seen.push(v);
      async function* outer() {
        yield* gen();
      }
      for await (const v of outer()) seen.push(v);
      return is("generators", seen, ["g", "g2", "g", "g2"]);
    });
  });

  await check("microtask", async () => {
    const als = new AsyncLocalStorage();
    return als.run("m", async () => {
      const v = await new Promise((resolve) => queueMicrotask(() => resolve(als.getStore())));
      return v === "m" ? null : "microtask saw " + JSON.stringify(v);
    });
  });

  await check("timers", async () => {
    const a = new AsyncLocalStorage();
    const b = new AsyncLocalStorage();
    const out = await new Promise((resolve) => {
      const seen = [];
      a.run("t1", () => {
        setTimeout(() => {
          seen.push(a.getStore());
          b.run("t2", () => {
            setTimeout(() => {
              seen.push(a.getStore() + "+" + b.getStore());
              resolve(seen);
            }, 1);
          });
        }, 3);
      });
    });
    const cleared = await new Promise((resolve) => {
      const id = setTimeout(() => resolve("fired"), 1);
      clearTimeout(id);
      setTimeout(() => resolve("ok"), 5);
    });
    const interval = await new Promise((resolve) => {
      let n = 0;
      const seen = [];
      const id = setInterval(() => {
        seen.push(a.getStore());
        if (++n === 3) {
          clearInterval(id);
          resolve(seen);
        }
      }, 1);
    });
    const nested = await a.run("n1", async () => {
      const v = await new Promise((res) => setTimeout(() => res(a.getStore()), 1));
      return v;
    });
    return is("timers", [out, cleared, interval, nested], [["t1", "t1+t2"], "ok", [undefined, undefined, undefined], "n1"]);
  });

  await check("settled-elsewhere", async () => {
    const a = new AsyncLocalStorage();
    const b = new AsyncLocalStorage();
    let resolveIt;
    const gate = new Promise((resolve) => {
      resolveIt = resolve;
    });
    const waiting = a.run("A", () => gate.then((v) => a.getStore() + v));
    b.run("B", () => resolveIt("!"));
    return is("settled-elsewhere", await waiting, "A!");
  });

  await check("unhandled", async () => {
    const als = new AsyncLocalStorage();
    await als.run("u", async () => {
      Promise.reject(new Error("unobserved"));
      await later(10, null);
      if (als.getStore() !== "u") throw new Error("store lost after an unhandled rejection");
    });
    return null;
  });

  await check("streams", async () => {
    const als = new AsyncLocalStorage();
    const seen = [];
    const ts = new TransformStream({
      start() {
        seen.push("start");
      },
      transform(chunk, ctl) {
        seen.push("transform:" + chunk);
        ctl.enqueue(chunk);
      },
    });
    const rs = new ReadableStream({
      start(c) {
        seen.push("readable");
        c.enqueue("y");
        c.close();
      },
    });
    const out = [];
    await als.run("st", async () => {
      const w = ts.writable.getWriter();
      const r = ts.readable.getReader();
      const reading = r.read();
      await w.write("x");
      out.push((await reading).value);
      const rr = rs.getReader();
      out.push((await rr.read()).value);
    });
    // Only the plumbing is shared: whether callbacks see the store differs per runtime
    // (Node detaches them), so the store assertions live in the BLADE app below.
    return is("streams", [seen, out], [["start", "readable", "transform:x"], ["x", "y"]]);
  });

  await check("storm", async () => {
    const als = new AsyncLocalStorage();
    const seed = (n) => () => (n = (n * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const chain = (tag, steps) =>
      als.run(tag, async () => {
        const rand = seed(tag.length * 7919 + steps);
        for (let i = 0; i < steps; i++) {
          const pick = rand();
          if (pick < 0.3) await i;
          else if (pick < 0.5) await Promise.resolve(i).then((x) => x);
          else if (pick < 0.7) await Promise.all([i, i + 1]).then(() => 0);
          else if (pick < 0.85) await later(0, i);
          else await Promise.resolve(i).catch(() => 0).finally(() => {});
          if (als.getStore() !== tag) return "BAD at step " + i + ": saw " + JSON.stringify(als.getStore());
          if (pick > 0.9) {
            const inner = await als.run(tag + ".", async () => {
              await later(0, 0);
              return als.getStore();
            });
            if (inner !== tag + ".") return "BAD nesting: saw " + JSON.stringify(inner);
          }
        }
        return "ok:" + tag;
      });
    const tags = Array.from({ length: 20 }, (_, i) => "chain-" + i);
    const out = await Promise.all(tags.map((t) => chain(t, 40)));
    return is("storm", out, tags.map((t) => "ok:" + t));
  });

  await check("module", async () => {
    const keys = Object.keys(ah);
    const want = ["AsyncLocalStorage", "AsyncResource", "asyncWrapProviders", "createHook", "executionAsyncId", "executionAsyncResource", "triggerAsyncId"];
    const missing = want.filter((k) => !keys.includes(k));
    if (missing.length > 0) return "missing exports: " + missing.join(",");
    // The current execution id differs per runtime (workerd answers 0); only its shape is shared.
    if (typeof ah.executionAsyncId() !== "number" || typeof ah.triggerAsyncId() !== "number") return "ids are not numbers";
    if (typeof ah.executionAsyncResource() !== "object") return "no execution resource";
    if (ah.createHook({}).enable().disable() === null) return "hook chain breaks";
    return null;
  });

  return results;
}
