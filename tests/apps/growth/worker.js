// Hands every body on and forgets it: neither the Worker nor the object may keep anything.
import { DurableObject } from "cloudflare:workers";

export class Echo extends DurableObject {
  async echo(text) { return text; }
}

export default {
  async fetch(request, env) {
    const read = async () => request.text();
    if (request.method === "GET") return Response.json({ "hands a text on": await env.ECHO.getByName("one").echo("a") === "a" ? "ok" : "lost" });
    const text = await env.ECHO.getByName("one").echo(await read());
    return new Response(String(text.length));
  },
};
