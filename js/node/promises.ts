// `node:timers/promises`, after Node's own: the sleep and interval promises. The work lives in
// `node:timers`, which cannot import this module back without a cycle, so this only re-exports.
import { promises } from "node:timers";

export type { TimerOptions } from "node:timers";

export const setTimeout = promises.setTimeout;
export const setImmediate = promises.setImmediate;
export const setInterval = promises.setInterval;
export const scheduler = promises.scheduler;

const _namespace = { setTimeout, setImmediate, setInterval, scheduler };
export default _namespace;
