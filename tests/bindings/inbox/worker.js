import { EmailMessage } from "cloudflare:email";
import { WorkerEntrypoint } from "cloudflare:workers";

export default class Inbox extends WorkerEntrypoint {
  async email(message) {
    const { from, to, headers, rawSize, raw } = message;
    if (this.env.CERT || this.env.RL) throw new Error("Leaked binding");
    const bytes = await new Response(raw).bytes();
    if (bytes.length !== rawSize || !new TextDecoder().decode(bytes).endsWith("body")) throw new Error("Lost bytes");
    if (to === "fwd@example.org") return this.env.KV.put("forwarded", headers.get("x-test"));
    const subject = headers.get("subject");
    switch (subject) {
      case "reject": return message.setReject("blocked");
      case "forward": return message.forward("fwd@example.org", new Headers({ "X-Test": "yes" }));
      case "oversize": {
        // The encoded header fits by itself but leaves too little room for the original message.
        const extra = new Headers({ "X-Test": "é".repeat(4 * 1024 * 1024 - 16) });
        try { await message.forward("fwd@example.org", extra); }
        catch (error) {
          if (error instanceof RangeError && message.canBeForwarded) return message.setReject(error.message);
          throw error;
        }
        throw new Error("Oversized forward accepted");
      }
      case "reply": return message.reply(new EmailMessage(to, from, "From: in@example.org\r\nTo: out@example.org\r\n\r\nanswer"));
      case "background":
      case "background-error": {
        const reply = new ReadableStream({
          async start(controller) {
            await new Promise(resolve => setTimeout(resolve, 25));
            controller.enqueue(new TextEncoder().encode("From: in@example.org\r\nTo: out@example.org\r\n\r\n" + subject));
            controller.close();
          },
        });
        this.ctx.waitUntil(Promise.reject(new Error("other background work failed")));
        this.ctx.waitUntil(message.reply(new EmailMessage(to, from, reply)));
        if (subject === "background-error") throw new Error("handler failed");
        return;
      }
      default: throw new Error("Missing subject");
    }
  }
}
