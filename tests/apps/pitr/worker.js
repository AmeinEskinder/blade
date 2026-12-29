import { DurableObject } from "cloudflare:workers";

export class Child extends DurableObject {
  set(value) { this.ctx.storage.kv.put("child", value); }
  read() { return this.ctx.storage.kv.get("child"); }
  async refused() {
    try { await this.ctx.storage.getCurrentBookmark(); } catch { return true; }
    return false;
  }
}

export class Root extends DurableObject {
  memory = 0;
  child() { return this.ctx.facets.get("child", () => ({ class: this.ctx.exports.Child })); }
  alarm() {}
  async write(value) {
    const s = this.ctx.storage;
    this.memory++;
    s.sql.exec("CREATE TABLE IF NOT EXISTS t(v); DELETE FROM t; INSERT INTO t VALUES (?)", value);
    await s.put("v", value);
    await this.child().set(value);
    await s.setAlarm(4102444800000 + Number(value));
    return s.getCurrentBookmark();
  }
  async read() {
    const s = this.ctx.storage;
    return [s.sql.exec("SELECT v FROM t").one().v, await s.get("v"), await this.child().read(), await s.getAlarm(), this.memory];
  }
  async verify() {
    const s = this.ctx.storage;
    const mark = await s.getCurrentBookmark();
    const now = Date.now();
    const errors = [];
    await s.transaction(async () => {
      try { await s.getCurrentBookmark(); errors.push("open transaction"); } catch {}
    });
    for (const bad of [0, now + 60000, new Date(NaN)]) {
      try { await s.getBookmarkForTime(bad); errors.push("time"); } catch {}
    }
    for (const bad of ["", "invalid", mark.slice(0, -1) + (mark.endsWith("a") ? "b" : "a")]) {
      try { await s.onNextSessionRestoreBookmark(bad); errors.push("bookmark"); } catch {}
    }
    return {
      "future, expired and invalid": errors.length ? errors.join() : "ok",
      "root only": await this.child().refused() ? "ok" : "facet",
      "Date and number": (await s.getBookmarkForTime(now)) === mark &&
        (await s.getBookmarkForTime(new Date(now))) === mark ? "ok" : "wrong",
    };
  }
  at(ms) { return this.ctx.storage.getBookmarkForTime(Number(ms)); }
  mark() { return this.ctx.storage.getCurrentBookmark(); }
  schedule(token) { return this.ctx.storage.onNextSessionRestoreBookmark(token); }
  async reset(token) {
    if (token) await this.schedule(token);
    this.ctx.abort("start a new session");
  }
}

export default {
  async fetch(request, env) {
    const [, action, argument] = new URL(request.url).pathname.split("/");
    if (action === "up") return new Response("up");
    const root = env.ROOT.getByName(action ? "test" : "check");
    if (!action) {
      await root.write("1");
      return Response.json(await root.verify());
    }
    if (action === "reset") {
      try { await root.reset(argument); } catch { return new Response("aborted"); }
    }
    if (action === "read") return Response.json(await root.read());
    return new Response(await root[action](argument));
  },
};
