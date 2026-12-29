// With manual close replies the end that was closed stays closing: the close
// event still fires, but nothing is answered until close() is called back.
export default {
  async fetch(request) {
    if (new URL(request.url).pathname !== "/close") return new Response("not found", { status: 404 });
    const [client, server] = Object.values(new WebSocketPair());
    client.accept();
    server.accept();
    let serverCalls = 0;
    const serverSaw = new Promise((resolve) => {
      server.onclose = (event) => { serverCalls++; resolve(event.code); };
    });
    let clientCalls = 0;
    client.onclose = () => { clientCalls++; };
    client.close(1000, "done");
    const mid = {
      serverCode: await serverSaw,
      serverState: server.readyState,
      clientState: client.readyState,
      serverCalls,
      clientCalls,
    };
    const clientSaw = new Promise((resolve) => {
      client.onclose = (event) => resolve(event.code);
    });
    server.close();
    return new Response(JSON.stringify({
      mid,
      clientCode: await clientSaw,
      serverState: server.readyState,
      clientState: client.readyState,
    }), { headers: { "content-type": "text/plain; charset=utf-8" } });
  },
};
