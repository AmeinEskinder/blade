// Copyright (c) 2017-2022 Cloudflare, Inc.
// Licensed under the Apache 2.0 license found in the LICENSE file or at:
//     https://opensource.org/licenses/Apache-2.0
//
// From workerd's `src/node/os.ts` (commit 16784a293862ee3eae7f57b0969fe83c1835c735),
// with its `node-internal:` natives replaced by the checks beside them. Like workerd's, an
// exceedingly minimal implementation: every value a worker may see, nothing of the machine.

import { Buffer as _Buffer } from "node:buffer";
import { invalidArgType, invalidArgValue } from "node:internal/errors";

// We always assume POSIX in the workers environment
export const EOL = "\n";
export const devNull = "/dev/null";

const signals = {
  SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGILL: 4, SIGTRAP: 5, SIGABRT: 6, SIGIOT: 6, SIGBUS: 7,
  SIGFPE: 8, SIGKILL: 9, SIGUSR1: 10, SIGSEGV: 11, SIGUSR2: 12, SIGPIPE: 13, SIGALRM: 14,
  SIGTERM: 15, SIGCHLD: 17, SIGSTKFLT: 16, SIGCONT: 18, SIGSTOP: 19, SIGTSTP: 20, SIGTTIN: 21,
  SIGTTOU: 22, SIGURG: 23, SIGXCPU: 24, SIGXFSZ: 25, SIGVTALRM: 26, SIGPROF: 27, SIGWINCH: 28,
  SIGIO: 29, SIGPOLL: 29, SIGPWR: 30, SIGSYS: 31,
};

export function availableParallelism(): number {
  return 1;
}

export function arch(): string {
  return "x64";
}

export function cpus(): unknown[] {
  return [];
}

export function endianness(): "LE" | "BE" {
  return "LE";
}

export function freemem(): number {
  return 0;
}

export function getPriority(pid?: number): number {
  if (pid !== undefined && (typeof pid !== "number" || !Number.isInteger(pid))) {
    throw invalidArgType("pid", "an integer", pid);
  }
  return 0;
}

export function homedir(): string {
  return "/tmp/";
}

export function hostname(): string {
  return "localhost";
}

export function loadavg(): number[] {
  return [0, 0, 0];
}

export function machine(): string {
  return "x86_64";
}

export function networkInterfaces(): Record<string, unknown> {
  return {};
}

export function platform(): string {
  return "linux";
}

export function release(): string {
  return "";
}

export function setPriority(pid: number, priority: number): void {
  if (typeof pid !== "number") throw invalidArgType("pid", "of type number", pid);
  if (typeof priority !== "number") throw invalidArgType("priority", "of type number", priority);
}

export function tmpdir(): string {
  return "/tmp/";
}

export function totalmem(): number {
  return 0;
}

export function type(): string {
  return "Linux";
}

export function uptime(): number {
  return 0;
}

export function userInfo(options: { encoding?: string } = {}): Record<string, unknown> {
  if (options === null || typeof options !== "object") throw invalidArgType("options", "of type object", options);
  const encoding = options.encoding ?? null;
  if (encoding !== null && encoding !== "buffer" && !_Buffer.isEncoding(encoding)) {
    throw invalidArgValue("options.encoding", encoding, "must be a valid encoding");
  }
  return {};
}

export function version(): string {
  return "";
}

export const constants = {
  UV_UDP_REUSEADDR: 4,
  dlopen: {
    RTLD_LAZY: 1,
    RTLD_NOW: 2,
    RTLD_GLOBAL: 256,
    RTLD_LOCAL: 0,
    RTLD_DEEPBIND: 8,
  },
  errno: {
    E2BIG: 7, EACCES: 13, EADDRINUSE: 98, EADDRNOTAVAIL: 99, EAFNOSUPPORT: 97, EAGAIN: 11,
    EALREADY: 114, EBADF: 9, EBADMSG: 74, EBUSY: 16, ECANCELED: 125, ECHILD: 10,
    ECONNABORTED: 103, ECONNREFUSED: 111, ECONNRESET: 104, EDEADLK: 35, EDESTADDRREQ: 89,
    EDOM: 33, EDQUOT: 122, EEXIST: 17, EFAULT: 14, EFBIG: 27, EHOSTUNREACH: 113, EIDRM: 43,
    EILSEQ: 84, EINPROGRESS: 115, EINTR: 4, EINVAL: 22, EIO: 5, EISCONN: 106, EISDIR: 21,
    ELOOP: 40, EMFILE: 24, EMLINK: 31, EMSGSIZE: 90, EMULTIHOP: 72, ENAMETOOLONG: 36,
    ENETDOWN: 100, ENETRESET: 102, ENETUNREACH: 101, ENFILE: 23, ENOBUFS: 105, ENODATA: 61,
    ENODEV: 19, ENOENT: 2, ENOEXEC: 8, ENOLCK: 37, ENOLINK: 67, ENOMEM: 12, ENOMSG: 42,
    ENOPROTOOPT: 92, ENOSPC: 28, ENOSR: 63, ENOSTR: 60, ENOSYS: 38, ENOTCONN: 107,
    ENOTDIR: 20, ENOTEMPTY: 39, ENOTSOCK: 88, ENOTTY: 25, ENXIO: 6, EOPNOTSUPP: 95,
    EOVERFLOW: 75, EPERM: 1, EPIPE: 32, EPROTO: 71, EPROTONOSUPPORT: 93, EPROTOTYPE: 91,
    ERANGE: 34, EROFS: 30, ESPIPE: 29, ESRCH: 3, ESTALE: 116, ETIME: 62, ETIMEDOUT: 110,
    ETXTBSY: 26, EWOULDBLOCK: 11, EXDEV: 18,
  },
  signals,
  priority: {
    PRIORITY_LOW: 19,
    PRIORITY_BELOW_NORMAL: 10,
    PRIORITY_NORMAL: 0,
    PRIORITY_ABOVE_NORMAL: -7,
    PRIORITY_HIGH: -14,
    PRIORITY_HIGHEST: -20,
  },
};

const _namespace = {
  EOL, devNull, constants, availableParallelism, arch, cpus, endianness, freemem, getPriority,
  homedir, hostname, loadavg, machine, networkInterfaces, platform, release, setPriority, tmpdir,
  totalmem, type, uptime, userInfo, version,
};

export default _namespace;
