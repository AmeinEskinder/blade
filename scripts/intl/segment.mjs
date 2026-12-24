// Writes pkg/intl/segment_tables.blood by the Unicode properties of the pinned workerd:
//   node scripts/intl/segment.mjs [PORT]
import { writeFileSync } from "node:fs";
import { startWorkerd } from "./workerd.mjs";

const { ask, stop } = await startWorkerd(new URL("classes.js", import.meta.url), 1, Number(process.argv[2] ?? 8960));
const { wb, sb } = await ask({});
stop();
const constant = (name, rows) => {
  const packed = rows.map(([from, to, cls]) => `${(BigInt(from) << 26n) | (BigInt(to) << 5n) | BigInt(cls)}u64`);
  const lines = Array.from({ length: Math.ceil(rows.length / 8) }, (_, i) => `    ${packed.slice(i * 8, i * 8 + 8).join(", ")},`);
  return `priv const ${name}: [u64; ${rows.length}] = [\n${lines.join("\n")}\n]\n`;
};
writeFileSync(new URL("../../pkg/intl/segment_tables.blood", import.meta.url), `/// Written by scripts/intl/segment.mjs. Do not edit. Each number is a range of characters beyond ASCII, sorted: the first in
/// the bits from 26 on, the last from 5 on, and their class.
namespace intl

${constant("WB_RANGES", wb)}
${constant("SB_RANGES", sb)}`);
