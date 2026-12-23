import { Counter } from "./counter.js";

export { Counter };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const [, action, name = "main"] = url.pathname.split("/");
    if (action === "") return new Response(env.GREETING);

    // Two programs that never finish: the first is stopped inside the VM, the second from outside.
    if (action === "loop") for (;;) {}
    if (action === "regex") return new Response(String(/^(a+)+$/.test("a".repeat(40) + "b")));

    const counter = env.COUNTER.getByName(name);
    if (action === "stats") return Response.json(await counter.stats());
    if (action === "increment") return Response.json(await counter.increment());
    return counter.fetch(request);
  },
};
