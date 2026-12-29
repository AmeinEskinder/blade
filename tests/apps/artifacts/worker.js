// Exercises the Artifacts binding: create (with its initial token), token mint and
// revoke, fork, import, and object-backed reads. Every route answers one JSON value so
// the shell part can pin behavior without speaking the protocol itself.
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
const fail = (e) => json({ error: `${e.name}: ${e.message}`, code: e.code, numericCode: e.numericCode }, 500);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const repos = env.REPOS;
    try {
      if (url.pathname === "/setup") {
        const name = url.searchParams.get("name") ?? "demo";
        const created = await repos.create(name);
        return json(created);
      }
      if (url.pathname === "/repo") {
        const repo = await repos.get(url.searchParams.get("name") ?? "demo");
        const info = await repo.info();
        const refs = await repo.listRefs();
        return json({ info, refs });
      }
      if (url.pathname === "/tokens") {
        const repo = await repos.get("demo");
        const minted = await repo.createToken("write", 3600);
        const listed = await repo.listTokens();
        return json({ minted, listed });
      }
      if (url.pathname === "/revoke") {
        const repo = await repos.get("demo");
        const minted = await repo.createToken("write", 3600);
        const revoked = await repo.revokeToken(minted.id);
        const listed = await repo.listTokens();
        return json({ revoked, remaining: listed.tokens.length });
      }
      if (url.pathname === "/fork") {
        const repo = await repos.get("demo");
        const forked = await repo.fork("demo-fork");
        return json(await forked.info());
      }
      if (url.pathname === "/reads") {
        const repo = await repos.get("demo");
        const log = await repo.log();
        const tree = await repo.readTree({ ref: "HEAD", recursive: true });
        const file = await repo.readFile({ ref: "HEAD", path: "hello.txt" });
        return json({
          log: log.map((c) => ({ hash: c.hash, message: c.message })),
          tree,
          file: file === null ? null : await file.text(),
        });
      }
      if (url.pathname === "/import") {
        const body = new Uint8Array(await request.arrayBuffer());
        const out = await repos.import({ name: "imported", bundle: body.buffer });
        return json(out);
      }
      return new Response("not found", { status: 404 });
    } catch (e) {
      return fail(e);
    }
  },
};
