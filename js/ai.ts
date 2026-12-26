// The Workers AI binding. A service speaks workerd's internal protocol. For an
// external run, only egress knows the endpoint and attaches its credentials.
class AiInternalError extends Error {
  name = "AiInternalError";
}
class InferenceUpstreamError extends Error {
  name = "InferenceUpstreamError";
}

interface AiGatewayOptions {
  id: string;
  skipCache?: boolean;
  cacheKey?: string;
  cacheTtl?: number;
  collectLog?: boolean;
  requestTimeoutMs?: number;
  metadata?: object;
  retries?: { maxAttempts?: number; retryDelayMs?: number; backoff?: string };
}

const _aiGatewayHeaders = (headers: Headers, gateway: AiGatewayOptions): void => {
  const values = {
    "gateway-id": gateway.id,
    "skip-cache": gateway.skipCache,
    "cache-key": gateway.cacheKey,
    "cache-ttl": gateway.cacheTtl,
    "collect-log": gateway.collectLog,
    "request-timeout": gateway.requestTimeoutMs,
    "max-attempts": gateway.retries?.maxAttempts,
    "retry-delay": gateway.retries?.retryDelayMs,
    backoff: gateway.retries?.backoff,
    metadata: JSON.stringify(gateway.metadata),
  };
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) headers.set("cf-aig-" + key, String(value));
  }
};

interface AiOptions {
  prefix?: string;
  extraHeaders?: HeadersInit;
  signal?: AbortSignal;
  gateway?: AiGatewayOptions;
  returnRawResponse?: boolean;
}

const _aiObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object";

const _aiStream = (inputs: Record<string, unknown>, gateway: boolean) => {
  const streams = [];
  for (const [key, value] of Object.entries(inputs)) {
    if (value instanceof ReadableStream) streams.push({ key, body: value, contentType: undefined });
    else if (_aiObject(value) && value.body instanceof ReadableStream) streams.push({ key, body: value.body, contentType: value.contentType });
  }
  if (!streams.length) return null;
  if (streams.length > 1) {
    throw new AiInternalError("Multiple ReadableStreams are not supported. Found streams in keys: [" + streams.map(s => s.key).join(", ") + "]");
  }
  const { key, body, contentType } = streams[0];
  if (!contentType) throw new AiInternalError("Content-Type is required with ReadableStream inputs");
  if (gateway) throw new AiInternalError("AI Gateway does not support ReadableStreams yet.");
  const rest = { ...inputs };
  delete rest[key];
  return { body, type: String(contentType), rest };
};

const _aiService = async (target: string, path: string, body?: unknown): Promise<unknown> => {
  if (target === "net") throw new AiInternalError("This operation needs an AI service binding.");
  const request = new Request("https://workers-binding.ai" + path, body === undefined ? {} : {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const response = await _fetch(target, request);
  if (!response.ok) throw new InferenceUpstreamError(await response.text());
  const data = await response.json();
  return _aiObject(data) ? data.result : undefined;
};

interface AiDocument { name: string; blob: Blob }

class ToMarkdownService {
  #target: string;
  constructor(target: string) { this.#target = target; }
  supported(): Promise<unknown> {
    return _aiService(this.#target, "/to-everything/markdown/supported");
  }
  async transform(input: AiDocument | AiDocument[], options?: object): Promise<unknown> {
    const docs = Array.isArray(input) ? input : [input];
    const files = await Promise.all(docs.map(async ({ name, blob }) => {
      if (blob == null) throw new TypeError("Cannot read properties of " + blob + " (reading 'type')");
      if (typeof blob.arrayBuffer !== "function") throw new TypeError("blob.arrayBuffer is not a function");
      return { name, mimeType: blob.type, data: new Uint8Array(await blob.arrayBuffer()).toBase64() };
    }));
    const result = await _aiService(this.#target, "/to-everything/markdown/transformer", { files, options });
    return !Array.isArray(input) && Array.isArray(result) ? result[0] : result;
  }
}

class Ai {
  #target: string;
  #rest: boolean;
  lastRequestId: string | null = null;
  aiGatewayLogId: string | null = null;
  lastRequestHttpStatusCode: number | null = null;
  lastRequestInternalStatusCode: number | null = null;

  constructor(target: string, rest: boolean) {
    this.#target = target || _localWorker;
    this.#rest = rest && target === "net";
  }

  async run(model: string, inputs: Record<string, unknown>, options: AiOptions = {}): Promise<unknown> {
    if (options === null) throw new TypeError("Cannot destructure property 'prefix' of 'object null' as it is null.");
    if (inputs == null) throw new TypeError("Cannot convert undefined or null to object");
    const { prefix, extraHeaders, signal, ...params } = options;
    const id = prefix ? prefix + ":" + model : String(model);
    const gateway = params.gateway;
    const stream = _aiStream(inputs, !!gateway?.id);
    const headers = new Headers(extraHeaders);
    headers.set("content-type", stream?.type ?? "application/json");
    let response: Response;
    if (this.#target === "net") {
      if (stream) throw new AiInternalError("ReadableStream inputs need an AI service binding.");
      if (gateway?.id) _aiGatewayHeaders(headers, gateway);
      const body = JSON.stringify(this.#rest ? inputs : { ...inputs, model: id });
      const request = new Request("https://workers-binding.ai/run", { method: "POST", headers, body, signal });
      response = await _fetch("net", request, { kind: "ai", model: id });
    } else {
      headers.set("cf-consn-model-id", id);
      headers.set("cf-consn-sdk-version", "2.0.0");
      let url = "https://workers-binding.ai/" + (gateway?.id ? "ai-gateway/" : "") + "run?version=3";
      if (stream) url += "&userInputs=" + encodeURIComponent(JSON.stringify(stream.rest));
      const body = stream ? stream.body : JSON.stringify({ inputs, options: params });
      response = await _fetch(this.#target, new Request(url, { method: "POST", headers, body, signal }));
    }

    this.lastRequestId = response.headers.get("cf-ai-req-id");
    this.aiGatewayLogId = response.headers.get("cf-aig-log-id");
    this.lastRequestHttpStatusCode = response.status;
    this.lastRequestInternalStatusCode = null;
    if (params.returnRawResponse) return response;
    if (!response.ok) throw this.#error(await response.text());
    if (!response.headers.get("content-type")?.includes("application/json")) return response.body;
    const data = await response.json();
    if (this.#rest && _aiObject(data)) {
      if (data.success === false) throw this.#error(JSON.stringify(data));
      if ("result" in data) return data.result;
    }
    return data;
  }

  #error(text: string): Error {
    let data: unknown;
    try { data = JSON.parse(text); } catch { return new InferenceUpstreamError(text); }
    if (_aiObject(data)) {
      if (typeof data.internalCode === "number") {
        this.lastRequestInternalStatusCode = data.internalCode;
        const error = new InferenceUpstreamError(data.internalCode + ": " + data.description);
        if (typeof data.name === "string") error.name = data.name;
        return error;
      }
      const first: unknown = Array.isArray(data.errors) ? data.errors[0] : data.error;
      if (_aiObject(first) && typeof first.message === "string") {
        return new InferenceUpstreamError(first.code == null ? first.message : first.code + ": " + first.message);
      }
    }
    return new InferenceUpstreamError(text);
  }

  async models(params: Record<string, unknown> = {}): Promise<unknown> {
    if (params === null) throw new TypeError("Cannot convert undefined or null to object");
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(params)) {
      if (value == null) throw new TypeError("Cannot read properties of " + value + " (reading 'toString')");
      query.set(name, value.toString());
    }
    return _aiService(this.#target, "/ai-api/models/search?" + query);
  }

  toMarkdown(input?: AiDocument | AiDocument[], options?: object): ToMarkdownService | Promise<unknown> {
    const service = new ToMarkdownService(this.#target);
    return input === undefined ? service : service.transform(input, options);
  }
}
