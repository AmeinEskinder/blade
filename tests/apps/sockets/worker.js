// `/room/NAME` and `/echo-socket` are for tests/sockets.py; `GET /` checks what needs no client.
import { DurableObject } from "cloudflare:workers";

const refused = async (run) => {
  try { await run(); } catch (e) { return "ok"; }
  return "was allowed";
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.messages = 0;
    this.joined = 0;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch() {
    const { 0: client, 1: server } = new WebSocketPair();
    const number = ++this.joined;
    this.ctx.acceptWebSocket(server, ["n" + number]);
    server.serializeAttachment({ number });
    server.send("welcome " + number);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket, message) {
    this.messages++;
    const { number } = socket.deserializeAttachment();
    if (message instanceof ArrayBuffer) return socket.send(message);
    if (message === "close me") return socket.close(1000);
    if (message === "count") {
      const same = this.ctx.getWebSockets("n" + number)[0] === socket && this.ctx.getTags(socket)[0] === "n" + number;
      return socket.send("messages " + this.messages + ", I am " + number + ", open " + (same ? this.ctx.getWebSockets().length : "?"));
    }
    for (const s of this.ctx.getWebSockets()) s.send(number + ": " + message);
  }

  webSocketClose(socket, code, reason, wasClean) {
    const { number } = socket.deserializeAttachment();
    for (const s of this.ctx.getWebSockets()) s.send(number + " left: " + code + " " + reason + " " + wasClean);
  }

  async checks() {
    const pair = () => Object.values(new WebSocketPair());
    const [, used] = pair();
    this.ctx.acceptWebSocket(used);
    const [, raw] = pair();
    return {
      "accepting twice": await refused(() => this.ctx.acceptWebSocket(used)),
      "sending before accept": await refused(() => raw.send("x")),
      "a pair nobody accepted": await refused(() => _handOver(pair()[0])),
      "a bad close code": await refused(() => used.close(1006)),
      "a message over 1 MiB": await refused(() => used.send("x".repeat(1048577))),
      "sending after close": await refused(() => { used.close(1000, "done"); used.send("x"); }),
    };
  }
}

export default {
  async fetch(request, env) {
    const [, kind, name] = new URL(request.url).pathname.split("/");
    if (kind === "room") return env.ROOM.getByName(name).fetch(request);
    if (kind === "echo-socket") {
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      server.addEventListener("message", ({ data }) => server.send("worker: " + data));
      return new Response(null, { status: 101, webSocket: client });
    }
    if (kind === "closed-early") {
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      server.send("last");
      server.close(4000, "words");
      return new Response(null, { status: 101, webSocket: client });
    }
    return Response.json(await env.ROOM.getByName("checks").checks());
  },
};
