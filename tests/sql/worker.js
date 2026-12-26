// Runs the statements it gets, for run.py.
import { DurableObject } from "cloudflare:workers";

export class Sql extends DurableObject {
  run(statements) {
    return statements.map((statement) => {
      try {
        const named = typeof statement === "object";
        const cursor = this.ctx.storage.sql.exec(named ? statement.sql : statement);
        return named ? [cursor.columnNames, ...cursor.raw()] : [...cursor.raw()];
      } catch (e) { return e.message; }
    });
  }
}

export default {
  fetch: async (request, env) => Response.json(await env.SQL.getByName(new URL(request.url).pathname).run(await request.json())),
};
