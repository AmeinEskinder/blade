// The parts of JavaScript that npm packages lean on. Every file has `checks`, functions that answer
// true, and `kept`, values that an object makes in one call and tests in a later one: `/kept` works
// also when the object was saved and loaded in between.
import { DurableObject } from "cloudflare:workers";
import * as arrays from "./arrays.js";
import * as callbacks from "./callbacks.js";
import * as classes from "./classes.js";
import * as intl from "./intl.js";
import * as proxies from "./proxies.js";
import * as symbols from "./symbols.js";
import * as syntax from "./syntax.js";
import * as unicode from "./unicode.js";
import * as values from "./values.js";

const FILES = { arrays, callbacks, classes, intl, proxies, symbols, syntax, unicode, values };

const run = async (test) => {
  try {
    const got = await test();
    return got === true ? "ok" : "got " + String(got);
  } catch (e) {
    return String(e?.stack ?? e);
  }
};

const all = async (field, test) => {
  const results = {};
  for (const [file, { [field]: entries }] of Object.entries(FILES)) {
    for (const [name, entry] of Object.entries(entries)) {
      await new Promise((done) => setTimeout(done)); // Together they take longer than one turn may.
      results[file + ": " + name] = await run(() => test(entry, file + name));
    }
  }
  return results;
};

export class Keeper extends DurableObject {
  values = {};
  async keep() { return await all("kept", async ({ make }, key) => { this.values[key] = await make(); return true; }); }
  async test() { return await all("kept", ({ test }, key) => test(this.values[key])); }
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const keeper = env.KEEPER.getByName("keeper");
    if (path === "/kept") return Response.json(await keeper.test());
    const results = await all("checks", (check) => check());
    return Response.json({ ...results, ...(path === "/keep" ? await keeper.keep() : {}) });
  },
};
