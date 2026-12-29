import { connect } from "cloudflare:sockets";

export default {
  async fetch(request, env) {
    const host = new URL(request.url).hostname;
    // The host call alone must not grant access, even to someone who knows the id.
    __blade_send(null, { t: "req", to: "net", kind: "tcp", hyperdrive: "hd-1", token: "forged",
      id: 900001, body: 900002, host, port: 5432 });
    const socket = connect({ hostname: host, port: 5432 });
    try { await socket.opened; return new Response("open"); }
    catch { return new Response(typeof env.DB); }
  },
};
