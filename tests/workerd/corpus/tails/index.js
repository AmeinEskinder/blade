// The observer can also drive the producer. Read its trace on a separate request so workerd
// can finish the whole call tree before starting the tail event.
const reports = new Map();
export default {
  async fetch(req, env) {
    const [, action, name] = new URL(req.url).pathname.split("/");
    if (action === "send") {
      try {
        const res = await env.PRODUCER.fetch("https://producer.test/" + name, {
          method: "POST",
          headers: { authorization: "Bearer abc", cookie: "abc", "x-api-key": "secret", "x-tag": "public" },
        });
        return new Response(await res.text());
      } catch {
        return new Response("caught");
      }
    }
    for (let i = 0; i < 100 && !reports.has(name); i++) await scheduler.wait(10);
    if (!reports.has(name)) throw new Error("Missing trace " + name);
    return Response.json(reports.get(name));
  },
  tail(items) {
    for (const item of items) {
      const { request, response } = item.event;
      const headers = request.headers;
      const time = (entry) => typeof entry.timestamp === "number" && entry.timestamp >= item.eventTimestamp;
      reports.set(new URL(request.url).pathname.slice(1), [
        item.outcome, item.executionModel, item.truncated, typeof item.eventTimestamp, typeof item.cpuTime, typeof item.wallTime,
        request.method, request.url, response?.status,
        headers.authorization, headers.cookie, headers["x-api-key"], headers["x-tag"], request.getUnredacted().headers.cookie,
        item.logs.map(log => [time(log), log.level, log.message]),
        item.exceptions.map(error => [time(error), error.name, error.message]),
        item.diagnosticsChannelEvents.map(event => [time(event), event.channel, event.message.date ? [event.message.date.getTime(), ...event.message.bytes] : event.message]),
      ]);
    }
  },
};
