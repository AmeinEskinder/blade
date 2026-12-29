import { Hold } from "./hold.js";

export { Hold };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const [, action, name = "main"] = url.pathname.split("/");
    const hold = env.HOLD.getByName(name);
    if (action === "") {
      await hold.write();
      const state = await hold.read();
      return Response.json({ "write then read": state.other === "1" ? "ok" : "wrong" });
    }
    if (action === "read") return Response.json(await hold.read());
    if (action === "hold-open") return new Response(await hold.holdOpen(Number(url.searchParams.get("ms")) || 3000));
    if (action === "facet-hold") return new Response(await hold.facetHold(Number(url.searchParams.get("ms")) || 3000));
    if (action === "facet-read") return Response.json(await hold.facetRead());
    if (action === "write") return new Response(await hold.write());
    return new Response("not found\n", { status: 404 });
  },
};
