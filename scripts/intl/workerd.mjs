// Runs a module on the pinned workerd, several at once.
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdtemp, writeFile, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

const BINARY = new URL("../../tests/workerd/node_modules/@cloudflare/workerd-linux-64/bin/workerd", import.meta.url).pathname;

/// `ask` posts JSON to the module at the URL `file`, and answers what it does.
export const startWorkerd = async (file, count, firstPort) => {
  const dir = await mkdtemp(join(tmpdir(), "intl-"));
  const name = basename(file.pathname);
  await copyFile(file, join(dir, name));
  const children = [];
  for (let i = 0; i < count; i++) {
    await writeFile(join(dir, `${i}.capnp`), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (services = [(name = "main", worker = .worker)], sockets = [(name = "http", address = "127.0.0.1:${firstPort + i}", http = (), service = "main")]);
const worker :Workerd.Worker = (modules = [(name = "${name}", esModule = embed "${name}")], compatibilityDate = "2026-01-01");
`);
    children.push(spawn(BINARY, ["serve", join(dir, `${i}.capnp`)], { stdio: ["ignore", "ignore", "inherit"] }));
  }
  let next = 0;
  const busy = Array(count).fill(Promise.resolve());
  const post = async (port, question) => {
    for (let tries = 0; ; tries++) {
      try {
        const answer = await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: JSON.stringify(question) });
        if (!answer.ok) throw new Error(`${JSON.stringify(question).slice(0, 200)}: ${await answer.text()}`);
        return await answer.json();
      } catch (e) {
        if (!(e instanceof TypeError) || tries > 50) throw e;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  };
  const ask = (question) => {
    const i = next++ % count;
    const answer = busy[i].then(() => post(firstPort + i, question));
    busy[i] = answer.catch(() => {});
    return answer;
  };
  const stop = () => { for (const child of children) child.kill(); rmSync(dir, { recursive: true, force: true }); };
  return { ask, stop };
};
