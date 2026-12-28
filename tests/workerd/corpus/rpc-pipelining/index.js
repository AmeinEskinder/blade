import { DurableObject, RpcTarget, WorkerEntrypoint } from "cloudflare:workers";

class Counter extends RpcTarget {
  constructor(n, close) {
    super();
    this.n = n;
    this.close = close;
    this.events = ["make"];
  }
  add(n) {
    this.events.push("add");
    this.n += n;
    return this;
  }
  get value() {
    this.events.push("read");
    return [this.n, ...this.events];
  }
  get profile() { return new Profile(this.n); }
  [Symbol.dispose]() { this.close?.(); }
}

class Profile extends RpcTarget {
  constructor(n) { super(); this.n = n; }
  get details() { return { user: { displayName: "user-" + this.n } }; }
  email() { return this.n + "@example.org"; }
  fail() { throw new RangeError("middle"); }
}

const operations = (Base) => class extends Base {
  closed = 0;
  reads = 0;
  get next() { return ++this.reads; }
  get counter() { return new Counter(3); }
  async makeCounter(n) { return new Counter(n, () => this.closed++); }
  closes() { return this.closed; }
  data() { return { profile: { displayName: "Ada" }, items: [2, 4] }; }
  nameOfUser() { return "Kay"; }
  greet(name) { return "Hi " + name; }
  functionFor(n) { return (x) => new Counter(n + x); }
  fail() { throw new RangeError("first"); }
};
export class Obj extends operations(DurableObject) {}
export class Local extends operations(WorkerEntrypoint) {}

const attempt = async (run) => {
  try { return await run(); } catch (error) { return [error.name, error.message]; }
};

// The pinned workerd cannot serialize pending arguments. Compare the value with its
// explicit-await equivalent there. The one-subrequest BLADE tests exercise this
// without a fallback and fail if the sender resolves a same-target argument locally.
async function greeting(stub, arg) {
  try { return await stub.greet(arg); }
  catch (error) {
    if (error.name !== "DataCloneError" || !/type "Rpc(Promise|Property)"/.test(error.message)) throw error;
    return stub.greet(await arg);
  }
}

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path === "/health") return new Response("ok");
    const obj = env.OBJ.getByName(path);
    const service = env.SVC;
    if (path === "/object" || path === "/service") {
      const stub = path === "/object" ? obj : service;
      return Response.json([
        await stub.makeCounter(10).add(5).value,
        await stub.counter.add(2).profile.email(),
        await stub.makeCounter(4).profile.details.user.displayName,
        await stub.data().profile.displayName,
        await stub.data().items,
      ]);
    }
    if (path === "/capability") {
      using counter = await obj.makeCounter(7);
      using profile = await counter.add(2).profile;
      using copy = profile.dup();
      profile[Symbol.dispose]();
      return Response.json([await counter.profile.email(), await copy.details.user.displayName,
        await counter.add(3).add(4).value, await ctx.exports.Local.makeCounter(2).profile.email()]);
    }
    if (path === "/functions") {
      using fn = await service.functionFor(6);
      return Response.json([await obj.functionFor(2)(3).profile.email(), await fn(5).add(3).value]);
    }
    if (path === "/lazy") {
      const unused = obj.next;
      const call = obj.makeCounter(1);
      const property = call.profile.email;
      const log = [];
      const value = await property().then((v) => v.toUpperCase()).finally(() => log.push("done"));
      return Response.json([Object.prototype.toString.call(call), Object.prototype.toString.call(property),
        await obj.next, await unused, await unused, value, log, await call.add(2).profile.email()]);
    }
    if (path === "/arguments") {
      return Response.json([await greeting(obj, obj.data().profile.displayName),
        await greeting(service, service.nameOfUser()), await greeting(service, obj.data().profile.displayName),
        await greeting(obj, service.nameOfUser())]);
    }
    if (path === "/errors") {
      return Response.json([
        await attempt(() => obj.fail().add(1).value),
        await attempt(() => service.makeCounter(3).profile.fail().next),
        await attempt(() => obj.makeCounter(1).missing.email()),
        await attempt(() => obj.makeCounter(1).profile.n),
        await attempt(() => obj.data().profile.displayName()),
        await attempt(() => obj.makeCounter(1)()),
        await obj.makeCounter(4).missing().catch((e) => [e.name, e.message]),
      ]);
    }
    if (path === "/dispose") {
      const before = await obj.closes();
      {
        using pending = obj.makeCounter(5);
        await pending.profile.email();
      }
      const closed = await obj.closes() - before;
      const canceled = obj.makeCounter(10).add(3);
      canceled[Symbol.dispose]();
      return Response.json([closed, await attempt(() => canceled)]);
    }
    return new Response("not found", { status: 404 });
  },
};
