// `node:process`, after workerd's own: the identity a worker runs with. Values that never change
// in a worker are fixed; `env` holds the string bindings and vars from the config, like workerd's
// `nodejs_compat_populate_process_env`, and only when the compatibility date is new enough.
import { EventEmitter } from "node:events";
import { invalidArgType, notImplemented, AnyFn } from "node:internal/errors";

declare const require: (name: string) => unknown;

const _versions: Record<string, string> = {
  node: "22.23.4", v8: "", modules: "", zlib: "", brotli: "", zstd: "", ares: "", napi: "", llhttp: "",
  nghttp2: "", acorn: "", ada: "", simdutf: "", nbytes: "", ncrypto: "", uvwasi: "", uv: "", openssl: "",
  sqlite: "", icu: "", undici: "", simdjson: "", unicode: "", cldr: "", tz: "", cjs_module_lexer: "",
  amaro: "", merve: "",
};

const _features = {
  cached_builtins: true, debug: false, inspector: false, ipv6: true, openssl_is_boringssl: true,
  require_module: false, tls: true, tls_alpn: true, tls_ocsp: true, tls_sni: true, typescript: false, uv: true,
};

const _report = {
  compact: false, directory: "", filename: "", reportOnFatalError: false, reportOnSignal: false,
  reportOnUncaughtException: false, excludeNetwork: false, excludeEnv: false, signal: "SIGUSR2",
};

const _notImplemented = (name: string) => (): never => {
  throw notImplemented("process." + name);
};

export class Process extends EventEmitter {
  declare version: string;
  declare versions: Record<string, string>;
  declare platform: string;
  declare arch: string;
  declare release: { name: string; lts: boolean; sourceUrl: string; headersUrl: string };
  declare argv: string[];
  declare argv0: string;
  declare execPath: string;
  declare execArgv: string[];
  declare pid: number;
  declare ppid: number;
  declare title: string;
  declare env: Record<string, string>;
  declare exitCode: number | undefined;
  declare connected: boolean;
  declare debugPort: number;
  declare noDeprecation: boolean;
  declare throwDeprecation: boolean;
  declare traceDeprecation: boolean;
  declare features: Record<string, boolean>;
  declare report: Record<string, unknown>;
  declare config: Record<string, unknown>;
  declare moduleLoadList: string[];
  declare domain: null;
  declare constrainedMemory: () => number;
  declare availableMemory: () => number;
  constructor() {
    super();
    this.version = "v22.23.4";
    this.versions = { ..._versions };
    this.platform = "linux";
    this.arch = "x64";
    this.release = { name: "node", lts: true, sourceUrl: "", headersUrl: "" };
    this.argv = ["workerd"];
    this.argv0 = "workerd";
    this.execPath = "";
    this.execArgv = [];
    this.pid = 1;
    this.ppid = 0;
    this.title = "workerd";
    // `_start` fills `env` from the config once the program runs: workerd populates it for
    // compatibility dates from 2025-04-01 on, and leaves it empty before that.
    this.env = {};
    this.exitCode = undefined;
    this.connected = false;
    this.debugPort = 0;
    this.noDeprecation = false;
    this.throwDeprecation = false;
    this.traceDeprecation = false;
    this.features = { ..._features };
    this.report = { ..._report };
    this.config = {
      target_defaults: { default_configuration: "Release" },
      variables: {
        asan: 0, clang: 1, control_flow_guard: false, coverage: false, dcheck_always_on: 0,
        debug_nghttp2: false, debug_node: false, enable_lto: false, enable_pgo_generate: false,
        enable_pgo_use: false, error_on_warn: false, force_dynamic_crt: 0, gas_version: "",
        host_arch: "x64", icu_data_in: "../../deps/icu-tmp/icudt77l.dat", icu_endianness: "l",
        icu_gyp_path: "tools/icu/icu-generic.gyp", icu_path: "deps/icu", icu_small: false,
        icu_ver_major: "77", llvm_version: "0.0", node_byteorder: "little", node_debug_lib: false,
        node_enable_d8: false, node_enable_v8_vtunejit: false, node_install_corepack: true,
        node_install_npm: true, node_library_files: [], node_module_version: 127, node_no_browser_globals: false,
        node_prefix: "/", node_release_urlbase: "", node_shared: false, node_shared_brotli: false,
        node_shared_cares: false, node_shared_libuv: false, node_shared_nghttp2: false,
        node_shared_nghttp3: false, node_shared_openssl: false, node_shared_zlib: false, node_tag: "",
        node_target_type: "executable", node_use_bundled_v8: true, node_use_node_snapshot: true,
        node_use_openssl: true, node_use_v8_platform: true, node_with_ltcg: false, node_without_node_options: false,
        node_write_snapshot_as_array_literals: false, openssl_is_fips: false, openssl_quic: true,
        ossfuzz: false, shlib_suffix: "so.127", single_executable_application: true,
        single_executable_application_no_snapshot: true, target_arch: "x64", ubsan: 0,
        use_prefix_to_find_headers: false, v8_enable_atomic_object_field: true,
        v8_enable_extras: true, v8_enable_hugepage: false, v8_enable_i18n_support: true,
        v8_enable_inspector: true, v8_enable_lite_mode: false, v8_enable_object_print: true,
        v8_enable_pointer_compression: false, v8_enable_sandbox: false, v8_enable_short_builtin_calls: false,
        v8_enable_v8_checks: false, v8_no_strict_aliasing: 1, v8_optimized_debug: 2,
        v8_promise_internal_field_count: 1, v8_random_seed: 0, v8_trace_maps: 0, v8_use_siphash: true,
        want_separate_host_toolset: 0,
      },
    };
    this.moduleLoadList = [];
    this.domain = null;
    this.constrainedMemory = () => 0;
    this.availableMemory = () => 0;
    this.stdout = _stdio(1, true);
    this.stderr = _stdio(2, true);
    this.stdin = _stdio(0, false);
    (this.hrtime as unknown as Record<string, unknown>).bigint = (): bigint =>
      BigInt(Math.floor(performance.now() * 1e6)) * 1000n;
  }

  declare stdout: { fd: number; write: (text: unknown) => boolean };
  declare stderr: { fd: number; write: (text: unknown) => boolean };
  declare stdin: { fd: number; read: () => null };

  nextTick(callback: unknown, ...args: unknown[]): void {
    // workerd does not reject a bad callback up front; the call fails when it runs.
    queueMicrotask(() => (callback as (...args: unknown[]) => void)(...args));
  }

  hrtime(time?: [number, number]): [number, number] {
    const now = performance.now() / 1000;
    const seconds = Math.floor(now);
    const nanos = Math.floor((now - seconds) * 1e9);
    if (time === undefined) return [seconds, nanos];
    let s = seconds - time[0];
    let n = nanos - time[1];
    if (n < 0) { s -= 1; n += 1e9; }
    return [s, n];
  }

  uptime(): number { return 0; }

  memoryUsage(): { rss: number; heapTotal: number; heapUsed: number; external: number; arrayBuffers: number } {
    return { rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 };
  }

  resourceUsage(): Record<string, number> {
    return {
      userCPUTime: 0, systemCPUTime: 0, maxRSS: 0, sharedMemorySize: 0, unsharedDataSize: 0,
      unsharedStackSize: 0, minorPageFault: 0, majorPageFault: 0, swappedOut: 0, fsRead: 0, fsWrite: 0,
      ipcSent: 0, ipcReceived: 0, signalsCount: 0, voluntaryContextSwitches: 0, involuntaryContextSwitches: 0,
    };
  }

  cwd(): string { return "/bundle"; }
  umask(): number { return 18; }
  getuid(): number { return 0; }
  getgid(): number { return 0; }
  geteuid(): number { return 0; }
  getegid(): number { return 0; }
  getgroups(): number[] { return [0]; }

  emitWarning(warning: unknown, options?: unknown): void {
    const text = warning instanceof Error ? warning.stack ?? String(warning) : String(warning);
    const name = typeof options === "string" ? options : (options as { type?: string } | undefined)?.type;
    console.warn((name === undefined ? "Warning" : name) + ": " + text);
  }

  getBuiltinModule(id: unknown): unknown {
    if (typeof id !== "string") throw invalidArgType("id", "of type string", id);
    const supported = [
      "assert", "assert/strict", "buffer", "constants", "crypto", "diagnostics_channel", "events",
      "os", "path", "path/posix", "process", "punycode", "querystring", "string_decoder", "timers",
      "timers/promises", "url", "util",
    ];
    const name = id.startsWith("node:") ? id.slice(5) : id;
    if (!supported.includes(name)) return undefined;
    return _processRequire("node:" + name);
  }

  binding = _notImplemented("binding");
  dlopen = _notImplemented("dlopen");
  _linkedBinding = _notImplemented("_linkedBinding");
  cpuUsage = _notImplemented("cpuUsage");
  getActiveResourcesInfo = _notImplemented("getActiveResourcesInfo");
  hasUncaughtExceptionCaptureCallback = _notImplemented("hasUncaughtExceptionCaptureCallback");
  kill = _notImplemented("kill");
  execve = _notImplemented("execve");
  loadEnvFile = _notImplemented("loadEnvFile");
  chdir = _notImplemented("chdir");
  setuid = _notImplemented("setuid");
  setgid = _notImplemented("setgid");
  seteuid = _notImplemented("seteuid");
  setegid = _notImplemented("setegid");
  setgroups = _notImplemented("setgroups");
  initgroups = _notImplemented("initgroups");
  reallyExit = _notImplemented("reallyExit");
  abort = _notImplemented("abort");
  disconnect = _notImplemented("disconnect");
  openStdin = _notImplemented("openStdin");
  exit = _notImplemented("exit");
  send = _notImplemented("send");
  finalization = _notImplemented("finalization");
  setSourceMapsEnabled = _notImplemented("setSourceMapsEnabled");
  getSourceMapsSupport = _notImplemented("getSourceMapsSupport");
}

const _processRequire = (name: string): unknown => (require as unknown as AnyFn)(name);

const _stdio = (fd: number, writable: boolean): { fd: number; write: (text: unknown) => boolean; read: () => null } => ({
  fd,
  write: (text: unknown): boolean => {
    if (writable) __blade_log(fd === 2 ? "error" : "log", String(text));
    return true;
  },
  read: (): null => null,
});

const process = new Process();

export const {
  version, versions, platform, arch, release, argv, argv0, execPath, execArgv, pid, ppid, title,
  env, exitCode, connected, debugPort, noDeprecation, throwDeprecation, traceDeprecation, features,
  report, config, moduleLoadList, domain, stdout, stderr, stdin, nextTick, hrtime, uptime, memoryUsage,
  resourceUsage, cwd, umask, getuid, getgid, geteuid, getegid, getgroups, emitWarning, getBuiltinModule,
  binding, dlopen, cpuUsage, kill,
} = process;

export default process;
