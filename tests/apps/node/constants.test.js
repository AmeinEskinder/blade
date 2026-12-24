// Checks for `node:constants`: the flat flag tables.
import constants from "node:constants";
import { constants as osConstants } from "node:os";
import { assert, eq } from "./helpers.js";

export const checks = [
  ["constants", () => {
    eq(constants.SIGINT, 2);
    eq(constants.ENOENT, 2);
    eq(constants.O_RDONLY, 0);
    assert(typeof constants.RSA_PKCS1_PADDING === "number");
    eq(osConstants.errno.ENOENT, 2);
    eq(osConstants.signals.SIGINT, 2);
    eq(osConstants.priority.PRIORITY_NORMAL, 0);
    eq(osConstants.dlopen.RTLD_LAZY, 1);
  }]
];

export const meta = () => ({
  signals: constants.SIGINT, errno: constants.ENOENT, osErrno: osConstants.errno.EADDRINUSE,
});
