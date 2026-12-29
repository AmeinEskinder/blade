// the Node 24 process identity and bundled Wasm stack-frame source URLs.
// Every observation is a value so the transcript is stable on both runtimes.
import trap from "./trap.wasm";

const report = (value) =>
  new Response(JSON.stringify(value), {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });

const wasmFrame = () => {
  try {
    new WebAssembly.Instance(trap, {}).exports.boom();
  } catch (error) {
    const frame = String(error?.stack ?? "")
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.includes("wasm-function"));
    return { message: error?.message ?? null, frame: frame ?? null };
  }
  return { message: null, frame: null };
};

export default {
  fetch(request) {
    const pathname = new URL(request.url).pathname;
    if (pathname !== "/compat") return new Response("not found", { status: 404 });
    const flags = globalThis.Cloudflare?.compatibilityFlags ?? {};
    return report({
      process: {
        version: process.version,
        versionsNode: process.versions.node,
        nonEmptyVersions: Object.entries(process.versions)
          .filter(([, value]) => value !== ""),
      },
      wasm: wasmFrame(),
      flags: {
        nodejs_process_version_24: flags.nodejs_process_version_24,
        wasm_source_url_support: flags.wasm_source_url_support,
        new_module_registry: flags.new_module_registry,
        web_socket_auto_reply_to_close: flags.web_socket_auto_reply_to_close,
      },
    });
  },
};
