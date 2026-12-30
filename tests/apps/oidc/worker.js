// The OIDC mint behind `env.TOKEN.getToken()`, the fail-closed RS256 half,
// and the federated exchanges: each provider binding fetches a policy-valid
// URL, which the egress process exchanges host-side and signs. The `fail`
// routes return the refusal text so the shell asserts on it; nothing secret
// ever comes back (the provider answers as-is, and these answers are stub
// JSON).
const answer = async (binding, url, init) => {
  try {
    const res = await binding.fetch(url, init);
    return Response.json({ status: res.status, body: await res.text() });
  } catch (e) {
    return Response.json({ error: String((e && e.message) || e) });
  }
};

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
        results["federated refuses a non-AWS host"] = "fetched";
      } catch (e) {
        const message = String((e && e.message) || e);
        results["federated refuses a non-AWS host"] = message.includes("aws_host_not_allowed") ? "ok" : "other: " + message;
      }
      return Response.json(results);
    }
    if (url.pathname === "/token") {
      try {
        return Response.json({ token: await env.TOKEN.getToken() });
      } catch (e) {
        return Response.json({ error: String((e && e.message) || e) }, { status: 500 });
      }
    }
    if (url.pathname === "/forged") {
      // The raw host function with a binding this worker never declared:
      // the mint must refuse instead of signing as another worker.
      const answer = __blade_oidc("getToken", "NOPE", "https://evil.example", "ES256", "victim", "1");
      return Response.json(answer);
    }
    if (url.pathname === "/token-rs") {
      try {
        return Response.json({ token: await env.TOKEN_RS.getToken() });
      } catch (e) {
        return Response.json({ error: String((e && e.message) || e) }, { status: 500 });
      }
    }
    if (url.pathname === "/fed-aws") return answer(env.AWS, "https://s3.eu-west-1.amazonaws.com/stub-bucket/key");
    if (url.pathname === "/fed-gcp")
      return answer(env.GCP, "https://storage.googleapis.com/stub-bucket/o");
    if (url.pathname === "/fed-anthropic")
      return answer(
        env.ANTHROPIC,
        "https://api.anthropic.com/v1/messages",
        { method: "POST", body: JSON.stringify({ model: "m", messages: [] }) },
      );
    if (url.pathname === "/fed-openai") return answer(env.OPENAI, "https://api.openai.com/v1/models");
    if (url.pathname === "/fed-target")
      return answer(env.GCP_T, "https://run.example.com/run/invoke", { method: "POST", body: "{}" });
    if (url.pathname === "/fed-count") {
      const first = await env.AWS_COUNT.fetch("https://s3.eu-west-1.amazonaws.com/stub-bucket/counted");
      await first.text();
      const second = await env.AWS_COUNT.fetch("https://s3.eu-west-1.amazonaws.com/stub-bucket/counted");
      return Response.json({ first: first.status, second: second.status });
    }
    if (url.pathname === "/fed-timeout")
      return answer(env.AWS_SLOW, "https://s3.eu-west-1.amazonaws.com/stub-bucket/slow");
    if (url.pathname === "/fed-big")
      return answer(env.AWS_BIG, "https://s3.eu-west-1.amazonaws.com/stub-bucket/big");
    if (url.pathname === "/fed-redir")
      return answer(env.AWS_REDIR, "https://s3.eu-west-1.amazonaws.com/stub-bucket/redir");
    if (url.pathname === "/fed-refused")
      return answer(env.AWS, "https://example.com/not-allowed");
    if (url.pathname === "/fed-refused-sts")
      return answer(env.AWS, "https://sts.eu-west-1.amazonaws.com/");
    if (url.pathname === "/federated") {
      try {
        await env.AWS.fetch("https://api.openai.com/v1/models");
        return Response.json({ error: "nothing" }, { status: 500 });
      } catch (e) {
        return Response.json({ error: String((e && e.message) || e) });
      }
    }
    return new Response("nope", { status: 404 });
  },
};
