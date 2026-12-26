import process from "node:process";

export default {
  async fetch(request, env) {
    const { AI } = env;
    const path = new URL(request.url).pathname;
    if (path === "/up") return new Response("ok");
    if (path === "/forge") return env.UNBOUND.fetch(request);
    if (path === "/secret") return Response.json([env.BLADE_AI_TOKEN, process.env.BLADE_AI_TOKEN, process.env.AI_BEARER]);
    if (path === "/json") {
      const out = await AI.run("@cf/test/chat", { prompt: "hello" }, {
        gateway: { id: "demo", skipCache: true },
        extraHeaders: { authorization: "wrong", "x-test": "sent", host: "other.example" },
      });
      return Response.json([out, AI.lastRequestId, AI.aiGatewayLogId, AI.lastRequestHttpStatusCode]);
    }
    if (path === "/image") {
      const image = await AI.run("image", {});
      return Response.json([image instanceof ReadableStream, ...new Uint8Array(await new Response(image).arrayBuffer())]);
    }
    if (path === "/stream") {
      const stream = await AI.run("stream", { stream: true });
      const reader = stream.getReader();
      const first = await reader.read();
      // The server holds back the last event until the Worker has read the first.
      await AI.run("ack", {});
      const decoder = new TextDecoder();
      let text = decoder.decode(first.value);
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return new Response(text);
        text += decoder.decode(value);
      }
    }
    if (path === "/openai") return Response.json(await AI.run("chat", { messages: [{ role: "user", content: "hi" }] }));
    try {
      if (path === "/fetch") await fetch(request.url);
      else await AI.run(path === "/escape" ? "../admin" : "redirect", {});
      return new Response("allowed");
    } catch (e) {
      return new Response(e.message);
    }
  },
};
