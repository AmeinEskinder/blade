// Runs the statements it gets, for run.py.
import { DurableObject } from "cloudflare:workers";

export class Sql extends DurableObject {
  run(statements) {
    return statements.map((sql) => {
      try { return [...this.ctx.storage.sql.exec(sql).raw()]; } catch (e) { return e.message; }
    });
  }
}

export default {
  fetch: async (request, env) => Response.json(await env.SQL.getByName(new URL(request.url).pathname).run(await request.json())),
};
