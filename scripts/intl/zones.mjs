// The zone table: when the clocks of every time zone change. The times are those of this computer's tzdata,
// and workerd has to agree with every one of them, for its answers are the ones to give.
import { readFileSync } from "node:fs";
import { offsetAt, readZone } from "../../js/intl/offsets.ts";

const DIR = "/usr/share/zoneinfo/";

/// The changes of a TZif file with 64-bit times, and its rule for the time after them.
const changes = (zone) => {
  const file = readFileSync(DIR + zone);
  const header = (at) => [20, 24, 28, 32, 36, 40].map((o) => file.readUInt32BE(at + o));
  const [utc, wall, leap, times, types, chars] = header(0);
  const second = 44 + times * 5 + types * 6 + chars + leap * 8 + wall + utc;
  const [utc2, wall2, leap2, count, kinds, chars2] = header(second);
  const at = second + 44, type = at + count * 8, kind = type + count;
  const offset = (i) => file.readInt32BE(kind + i * 6);
  const list = [];
  for (let i = 0; i < count; i++) list.push([Number(file.readBigInt64BE(at + i * 8)), offset(file[type + i])]);
  const footer = file.subarray(kind + kinds * 6 + chars2 + leap2 * 12 + wall2 + utc2).toString().trim();
  return { first: offset(0), list, footer };
};
const write = ({ first, list, footer }) => {
  let last = first;
  list = list.filter(([, offset]) => { const changed = offset !== last; last = offset; return changed; });
  const encode = (list) => {
    const known = [...new Set([first, ...list.map(([, o]) => o)])];
    let before = 0;
    const text = list.map(([at, o]) => { const step = at - before; before = at; return known.indexOf(o).toString(36) + step.toString(36); });
    return [known.map((o) => o.toString(36)).join(" "), text.join(" "), footer.includes(",") ? footer : ""].join("|");
  };
  if (!footer.includes(",")) return encode(list);
  // The rule already says the last ones.
  let keep = list.length;
  while (keep > 1) {
    const zone = readZone(encode(list.slice(0, keep - 1)));
    const [[at, offset], [next, nextOffset]] = [list[keep - 2], list[keep - 1]];
    if (offsetAt(zone, at) !== offset || offsetAt(zone, next - 1) !== offset || offsetAt(zone, next) !== nextOffset) break;
    let still = true;
    for (let t = at; t < next; t += 30 * 86400) still &&= offsetAt(zone, t) === offset;
    if (!still) break;
    keep--;
  }
  return encode(list.slice(0, keep));
};
const seconds = (text) => {
  const found = /^GMT(?:([+-])(\d+):(\d+)(?::(\d+))?)?$/.exec(text);
  if (!found) throw new Error(`An offset: ${text}`);
  const [, sign, h = 0, m = 0, s = 0] = found;
  return (sign === "-" ? -1 : 1) * (h * 3600 + m * 60 + +s);
};

export const zoneTable = async (ask, zones) => {
  const names = readFileSync(DIR + "tzdata.zi", "utf8").split("\n").flatMap((l) => l[0] === "Z" ? [l.split(" ")[1]] : l[0] === "L" ? [l.split(" ")[2]] : []);
  for (const zone of zones) if (!names.includes(zone)) names.push(zone);
  const canonical = await ask({ what: "canonical", zones: names });
  const lines = [], read = new Map();
  for (const [i, name] of names.entries()) {
    const zone = canonical[i];
    if (zone === null) continue;
    if (!read.has(zone)) read.set(zone, write(changes(zone)));
    lines.push([name.toLowerCase(), zone]);
  }
  const asked = [...read].map(([zone, text]) => {
    const { times } = readZone(text);
    const at = times.flatMap((t) => [t - 1, t]);
    for (let year = 1871; year < 2060; year++) for (let month = 0; month < 12; month++) at.push(Date.UTC(year, month, 3, 7) / 1000);
    return [zone, at];
  });
  let wrong = 0;
  await Promise.all(asked.map(async ([zone, at]) => {
    const [answers] = await ask({ what: "offsets", zones: [[zone, at.map((t) => t * 1000)]] });
    const own = readZone(read.get(zone));
    const bad = at.filter((t, i) => seconds(answers[i]) !== offsetAt(own, t));
    if (bad.length > 0) { wrong++; console.log(`${zone}: workerd disagrees at ${bad.length} times, first ${new Date(bad.sort((a, b) => a - b)[0] * 1000).toISOString()}`); }
  }));
  if (wrong > 0) console.log(wrong, "zones differ from the tzdata of this computer");
  return lines.map(([name, zone]) => `${name}\t${JSON.stringify(zone)}`).concat([...read].map(([zone, text]) => `=${zone}\t${JSON.stringify(text)}`));
};
