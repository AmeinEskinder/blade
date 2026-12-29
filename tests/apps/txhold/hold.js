import { DurableObject } from "cloudflare:workers";

export class Hold extends DurableObject {
  async holdOpen(ms) {
    await this.ctx.storage.put("held", "1");
    // A transaction that outlives the turn: the answer below is not
    // confirmed until the transaction commits, several seconds later.
    this.ctx.waitUntil(this.ctx.storage.transaction(async () => {
      await scheduler.wait(ms);
      await this.ctx.storage.put("held", "2");
    }));
    return "opened";
  }
  async write() {
    await this.ctx.storage.put("other", "1");
    return "wrote";
  }
  async facetHold(ms) {
    const facet = this.ctx.facets.get("f", () => ({ class: Hold }));
    // The facet's transaction mirrors into this store: the answer below is
    // not confirmed until the facet's transaction commits.
    this.ctx.waitUntil(facet.holdOpen(ms));
    return "facet-opened";
  }
  async facetRead() {
    const facet = this.ctx.facets.get("f", () => ({ class: Hold }));
    return facet.read();
  }
  async read() {
    const s = this.ctx.storage;
    return { held: await s.get("held") ?? null, other: await s.get("other") ?? null };
  }
}
