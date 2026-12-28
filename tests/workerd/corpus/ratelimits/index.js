export default {
  async fetch(request, env) {
    const keys = new URL(request.url).pathname === "/shared" ? ["a", "a", "a"] : ["x", "y", "x", "x", "y"];
    const results = [];
    for (const key of keys) results.push((await env.RL.limit({ key })).success);
    return Response.json(results);
  },
};
