// A close frame is answered at once: both ends are closed and both saw it.
export default {
  async fetch(request) {
    if (new URL(request.url).pathname !== "/close") return new Response("not found", { status: 404 });
    const [client, server] = Object.values(new WebSocketPair());
    client.accept();
    server.accept();
    const serverSaw = new Promise((resolve) => {
      server.onclose = (event) => resolve(event.code);
    });
    const clientSaw = new Promise((resolve) => {
      client.onclose = (event) => resolve(event.code);
    });
    client.close(1000, "done");
    return new Response(JSON.stringify({
      serverCode: await serverSaw,
      clientCode: await clientSaw,
      serverState: server.readyState,
      clientState: client.readyState,
    }), { headers: { "content-type": "text/plain; charset=utf-8" } });
  },
};
