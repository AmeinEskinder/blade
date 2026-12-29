// The OIDC mint behind `env.TOKEN.getToken()`, and the fail-closed halves.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/") {
      const results = {};
      try {
        const token = await env.TOKEN.getToken();
        results["token"] = token.split(".").length === 3 ? "ok" : "not three parts";
      } catch (e) {
        results["token"] = String((e && e.stack) || e);
      }
      try {
        await env.TOKEN_RS.getToken();
        results["rs256 fails closed"] = "minted RS256";
      } catch (e) {
        const message = String((e && e.message) || e);
        results["rs256 fails closed"] = message === "env.TOKEN_RS.getToken(): RS256 is not served yet: declare the OIDC binding with alg ES256" ? "ok" : "other: " + message;
      }
      try {
        await env.AWS.fetch("https://api.openai.com/v1/models");
        results["federated fails closed"] = "fetched";
      } catch (e) {
        const message = String((e && e.message) || e);
        results["federated fails closed"] = message === "env.AWS.fetch() is declared but OIDC minting is not served yet" ? "ok" : "other: " + message;
      }
      return Response.json(results);
    }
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
