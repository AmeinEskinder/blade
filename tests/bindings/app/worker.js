import { EmailMessage } from "cloudflare:email";

export default {
  async email(message, env, ctx) {
    if (!ctx.waitUntil) throw new Error("No execution context");
    const raw = await new Response(message.raw).text();
    await env.KV.put("received", message.to + ":" + raw.split("\r\n\r\n")[1]);
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = url.pathname.slice(1);
    try {
      if (route === "up") return new Response("ready");
      if (route === "received") return new Response(await env.KV.get("received"));
      if (route === "version") return Response.json(env.VERSION);
      if (route === "RL" || route === "OLD") return Response.json(await env[route].limit({ key: url.search || "one" }));
      if (route === "fill") {
        const n = Number(url.searchParams.get("n") || "5000");
        const o = Number(url.searchParams.get("o") || "0");
        for (let i = o; i < o + n; i++) await env.RL.limit({ key: "fill-" + i });
        return new Response("filled " + n);
      }
      if (route === "bloat") {
        const blob = new Uint8Array(16384);
        const n = Number(url.searchParams.get("n") || "200");
        for (let i = 0; i < n; i++) env.METRICS.writeDataPoint({ indexes: ["b" + i], doubles: [i], blobs: [blob] });
        return new Response("bloated " + n);
      }
      if (route === "metrics") {
        const data = new Uint8Array([0, 1, 2, 255]);
        const result = env.METRICS.writeDataPoint({ indexes: ["ok"], doubles: [2.5], blobs: ["hi", data.subarray(1, 3), data.buffer] });
        data.fill(42);
        let rejected = 0;
        for (const point of [{ indexes: ["a", "b"] }, { indexes: ["é".repeat(49)] }, { doubles: Array(21).fill(1) },
          { blobs: Array(21).fill("") }, { blobs: [new ArrayBuffer(16384), "x"] }, { blobs: [false] }, { doubles: [NaN] }]) {
          try { env.METRICS.writeDataPoint(point); } catch { rejected++; }
        }
        return new Response(typeof result + ":" + rejected);
      }
      if (["CERT", "SECOND", "MISSING", "plain", "denied"].includes(route)) {
        const host = route === "denied" ? "localhost" : "127.0.0.1";
        const target = "https://" + host + ":" + url.searchParams.get("port") + (url.searchParams.has("bye") ? "/bye" : "/");
        const response = await (route === "plain" ? fetch(target) : env[route === "denied" ? "CERT" : route].fetch(target));
        return new Response(await response.text());
      }
      const from = route === "sender" ? "other@example.org" : "out@example.org";
      const to = route === "recipient" ? "other@example.org" : "in@example.org";
      const body = "From: " + from + "\r\nTo: " + to + "\r\nSubject: " + route + "\r\n\r\nbody";
      const raw = route === "missing" ? "no headers" : new Response(body).body;
      const mail = new EmailMessage(from, to, raw);
      const result = await (route === "local" || route === "webhook" ? env.LOCAL : env.MAIL).send(mail);
      if (!result.messageId) throw new Error("Missing id");
      if (route === "webhook" || route === "background") return new Response("sent");
      return new Response(await env.KV.get(route === "forward" ? "forwarded" : "received"));
    } catch (error) {
      return new Response("error " + error.message);
    }
  },
};
