// The OIDC mint behind `env.TOKEN.getToken()`, and the fail-closed halves.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/token") {
      try {
        return Response.json({ token: await env.TOKEN.getToken() });
      } catch (e) {
        return Response.json({ error: String(e && e.message || e) }, { status: 500 });
      }
    }
    if (url.pathname === "/token-rs") {
      try {
        return Response.json({ token: await env.TOKEN_RS.getToken() });
      } catch (e) {
        return Response.json({ error: String(e && e.message || e) }, { status: 500 });
      }
    }
    if (url.pathname === "/federated") {
      try {
        await env.AWS.fetch("https://api.openai.com/v1/models");
        return Response.json({ error: "nothing" }, { status: 500 });
      } catch (e) {
        return Response.json({ error: String(e && e.message || e) });
      }
    }
    return new Response("nope", { status: 404 });
  },
};
