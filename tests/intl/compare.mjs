#!/usr/bin/env node
// Asks worker.js the same questions about `Intl` on the pinned workerd and on bin/blade, and counts the answers that differ.
//   node tests/intl/compare.mjs [KIND [COUNT [SHOWN]]]
// Without KIND it asks all, and fails if one has more differences than LIMITS has for it: V8 answers a few rare
// questions in ways that follow no rule, and its `resolvedOptions` does not always tell what it does.
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startWorkerd } from "../../vendor/bless/scripts/intl/workerd.mjs";

/// In a hundred.
const LIMITS = {
  number: 7, numberRange: 3, plural: 1, duration: 1, date: 6, dateRange: 11,
  list: 0, relative: 0, displayNames: 0, locale: 1, collator: 1, segmenter: 0,
};
const PORT = Number(process.env.INTL_PORT ?? 8950);
const [only, count = "2000", shown = only ? "20" : "0"] = process.argv.slice(2);

const here = new URL(".", import.meta.url);
const { ask, stop } = await startWorkerd(new URL("worker.js", here), 1, PORT + 1,
  join(realpathSync(new URL("../workerd/node_modules/workerd", here)), "../@cloudflare/workerd-linux-64/bin/workerd"));
const data = await mkdtemp(join(tmpdir(), "intl-"));
const blade = spawn(new URL("../../bin/blade", here).pathname, ["serve", here.pathname, "--port", `${PORT}`, "--data", data], { stdio: ["ignore", "ignore", "inherit"] });
const askBlade = async (question) => {
  for (let tries = 0; ; tries++) {
    try {
      const answer = await fetch(`http://127.0.0.1:${PORT}/`, { method: "POST", body: JSON.stringify(question) });
      if (!answer.ok) throw new Error(`${JSON.stringify(question)}: ${answer.status} ${await answer.text()}`);
      return await answer.json();
    } catch (e) {
      if (!(e instanceof TypeError) || tries > 50) throw e;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
};
/// Marks that are not seen otherwise.
const visible = (text) => String(text).replace(/[\u00a0\u061c\u2009\u200e\u200f\u202f]/g, (c) => `<${c.charCodeAt(0).toString(16)}>`);

let failed = false;
try {
  for (const kind of only ? [only] : Object.keys(LIMITS)) {
    let differ = 0;
    for (let from = 0; from < Number(count); from += 200) {
      const question = { kind, from, count: 200 };
      const [theirs, ours] = await Promise.all([ask(question), askBlade(question)]);
      for (const [i, answer] of theirs.entries()) {
        const at = answer.findIndex((text, j) => text !== ours[i][j]);
        if (at < 0) continue;
        if (differ++ < Number(shown)) console.log(`${answer[0]}\n  workerd ${visible(answer[at])}\n  blade   ${visible(ours[i][at])}`);
      }
    }
    const share = differ / Number(count) * 100, bad = share > LIMITS[kind];
    failed ||= bad;
    console.log(`${bad ? "FAIL" : "ok  "} ${kind}: ${differ} of ${count} differ, ${LIMITS[kind]} % may`);
  }
} finally {
  blade.kill();
  stop();
  await rm(data, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
