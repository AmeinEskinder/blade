// Type checking only: never embedded in the binary (`scripts/js.sh` leaves it out).
// Each line states that BLADE's class or function is assignable to Cloudflare's
// type of the same name. What does not conform yet is listed below, sorted, with
// what is missing; nothing here is faked with a cast.

import type * as CF from "@cloudflare/workers-types";

const checkBlob: typeof CF.Blob = Blob;
const checkCompressionStream: typeof CF.CompressionStream = CompressionStream;
const checkDecompressionStream: typeof CF.DecompressionStream = DecompressionStream;
const checkFixedLengthStream: typeof CF.FixedLengthStream = FixedLengthStream;
const checkIdentityTransformStream: typeof CF.IdentityTransformStream = IdentityTransformStream;
const checkReadableStream: typeof CF.ReadableStream = ReadableStream;
const checkWritableStream: typeof CF.WritableStream = WritableStream;
const checkDigestStream: new (algorithm: string | CF.SubtleCryptoHashAlgorithm) => CF.DigestStream = crypto.DigestStream;
const checkWithEnv: typeof CF.CloudflareWorkersModule.withEnv = withEnv;
const checkTransformStream: typeof CF.TransformStream = TransformStream;
const checkTextEncoderStream: typeof CF.TextEncoderStream = TextEncoderStream;
const checkTextDecoderStream: typeof CF.TextDecoderStream = TextDecoderStream;
declare const ai: Ai;
const checkAi: Pick<CF.Ai, "aiGatewayLogId"> = ai;
const checkByteLengthQueuingStrategy: typeof CF.ByteLengthQueuingStrategy = ByteLengthQueuingStrategy;
const checkCountQueuingStrategy: typeof CF.CountQueuingStrategy = CountQueuingStrategy;
declare const cryptoKey: CryptoKey;
const checkCryptoKey: CF.CryptoKey = cryptoKey;
const checkSubtle: Pick<CF.SubtleCrypto, "generateKey" | "sign" | "verify" | "deriveBits" | "deriveKey" | "importKey"> = crypto.subtle;
declare const objectId: DurableObjectId;
const checkDurableObjectId: CF.DurableObjectId = objectId;
type NamespaceIds = Pick<CF.DurableObjectNamespace, "idFromName" | "idFromString" | "newUniqueId">;
declare const namespace: DurableObjectNamespace;
const checkNamespace: NamespaceIds & {
  jurisdiction(...args: Parameters<CF.DurableObjectNamespace["jurisdiction"]>): NamespaceIds;
} = namespace;
declare const cursor: Cursor;
const checkCursor: Pick<CF.SqlStorageCursor<Record<string, CF.SqlStorageValue>>, "close" | "columnNames" | "rowsRead" | "rowsWritten"> & Disposable = cursor;
declare const state: DurableObjectState;
const checkState: Pick<CF.DurableObjectState, "id" | "props" | "exports" | "waitUntil" | "blockConcurrencyWhile" | "abort" |
  "setHibernatableWebSocketEventTimeout" | "getHibernatableWebSocketEventTimeout"> & {
  facets: Pick<CF.DurableObjectFacets, "abort" | "delete" | "clone">;
} = state;
const checkStorage: Pick<CF.DurableObjectStorage, "transactionSync" | "sync" | "getAlarm" | "setAlarm" | "deleteAlarm" |
  "deleteAll" | "getCurrentBookmark" | "getBookmarkForTime" | "onNextSessionRestoreBookmark"> = state.storage;
const checkSql: Pick<CF.SqlStorage, "databaseSize"> = state.storage.sql;
const checkFacetGet: (...args: Parameters<CF.DurableObjectFacets["get"]>) => Pick<RpcStub, "fetch"> = state.facets.get;
declare const context: WorkerContext;
const checkContext: Pick<CF.ExecutionContext, "props" | "exports" | "waitUntil" | "passThroughOnException"> = context;
declare const objectStub: ReturnType<typeof _makeStub>;
const checkObjectStub: Pick<CF.DurableObjectStub, "id" | "name"> = objectStub;
// A provider rewrites methods and getters to promise-like results, including the
// callable result of invoking a remote function. The target's nominal brand stays private.
type RpcSurface = Pick<Promise<unknown>, "then" | "catch" | "finally"> & Disposable;
declare const remoteHandle: RemoteHandle;
const checkRpcPromise: RpcSurface = remoteHandle();
const checkRpcProperty: RpcSurface = _rpcProperty({ head: { t: "req" } }, ["value"]);
const checkRpcHandle: Disposable = remoteHandle.dup();
declare const r2Object: R2Object;
const checkR2Checksums: CF.R2Checksums = r2Object.checksums;
const checkR2Object: CF.R2Object = r2Object;
declare const queue: ReturnType<typeof _queueBinding>;
const checkQueue: Pick<CF.Queue, "metrics"> = queue;
declare const bucket: ReturnType<typeof _r2Bucket>;
const checkR2Bucket: Omit<CF.R2Bucket, "get" | "put"> = bucket;
declare const headers: Headers;
const checkHeaders: Omit<CF.Headers, "getAll" | "forEach"> = headers;
declare const request: Request;
const checkRequest: Pick<CF.Request, "url" | "method" | "integrity" | "keepalive" | "bodyUsed"> = request;
declare const response: Response;
const checkResponse: Pick<CF.Response, "url" | "status" | "statusText" | "ok" | "redirected" | "bodyUsed"> = response;
type SocketSurface = Pick<CF.Socket, "closed" | "opened" | "protocol" | "secureTransport" | "upgraded" | "close"> & {
  readonly readable: Pick<CF.Socket["readable"], "locked" | "cancel">;
  readonly writable: Pick<CF.Socket["writable"], "locked" | "abort" | "close">;
  startTls(...args: Parameters<CF.Socket["startTls"]>): SocketSurface;
};
const checkStubConnect: (...args: Parameters<CF.DurableObjectStub["connect"]>) => SocketSurface = objectStub.connect;
const checkServiceConnect: typeof checkStubConnect = _makeServiceStub("worker", "").connect;
const checkWebSocket: new (...args: ConstructorParameters<typeof CF.WebSocket>) =>
  Pick<CF.WebSocket, "url" | "readyState" | "protocol" | "extensions" | "binaryType" | "accept" | "close" | "send"> = WebSocket;
const checkScheduler: typeof CF.scheduler = scheduler;
const checkSetInterval: typeof CF.setInterval = setInterval;
const checkSetTimeout: typeof CF.setTimeout = setTimeout;
declare const loaderCode: LoaderCode;
const checkLoaderCode: Pick<CF.WorkerLoaderWorkerCode, "compatibilityDate" | "compatibilityFlags" | "mainModule" | "limits"> = loaderCode;
const checkStructuredClone: typeof CF.structuredClone = structuredClone;
declare const htmlTokens: [Doctype, Comment, DocumentEnd];
const checkHTMLTokens: [CF.Doctype, CF.Comment, CF.DocumentEnd] = htmlTokens;

declare const worker: ReturnType<ReturnType<typeof _workerLoader>["load"]>;
const checkLoaderClass: (...args: Parameters<CF.WorkerStub["getDurableObjectClass"]>) => object = worker.getDurableObjectClass;
declare const workerCode: CF.WorkerLoaderWorkerCode;
const checkLoaderTails: Pick<LoaderCode, "tails"> = workerCode;
declare const workflow: WorkflowImpl;
declare const workflowInstance: WorkflowInstance;
declare const workflowStep: WorkflowStep;
const checkWorkflowDelete: Pick<CF.Workflow, "deleteBatch"> = workflow;
const checkWorkflowInstance: Pick<CF.WorkflowInstance, "id" | "status" | "pause" | "resume" | "restart" | "terminate" | "sendEvent" | "delete"> = workflowInstance;
const checkWorkflowCreate: (options?: CF.WorkflowInstanceCreateOptions) => Promise<typeof checkWorkflowInstance> = workflow.create;
const checkWorkflowBatch: (batch: CF.WorkflowInstanceCreateOptions[]) => Promise<typeof checkWorkflowInstance[]> = workflow.createBatch;
const checkWorkflowGet: (id: string) => Promise<typeof checkWorkflowInstance> = workflow.get;
const checkWorkflowSubscribe: CF.WorkflowInstance["subscribe"] = workflowInstance.subscribe;
const checkWorkflowSleep: Pick<CF.CloudflareWorkersModule.WorkflowStep, "sleep" | "sleepUntil"> = workflowStep;

declare const mail: EmailMessage;
declare const sender: ReturnType<typeof _sendEmail>;
declare const limiter: ReturnType<typeof _rateLimit>;
declare const version: ReturnType<typeof _versionMetadata>;
declare const dataset: ReturnType<typeof _analyticsDataset>;
declare const mtls: ReturnType<typeof _mtlsFetcher>;
const checkEmailMessage: CF.EmailMessage = mail;
const checkSendEmail: CF.SendEmail = sender;
const checkRateLimit: CF.RateLimit = limiter;
const checkVersion: CF.WorkerVersionMetadata = version;
const checkAnalytics: CF.AnalyticsEngineDataset = dataset;
const checkMtls: (input: Extract<Parameters<CF.Fetcher["fetch"]>[0], string>) => Promise<typeof checkResponse> = mtls.fetch;

declare const trace: TraceItem;
const checkTrace: CF.TraceItem = trace;

// Reports the checks as one suite: every line above is used here.
export const conformance: unknown[] = [
  checkBlob, checkCompressionStream, checkDecompressionStream, checkFixedLengthStream, checkIdentityTransformStream,
  checkReadableStream, checkWritableStream, checkTransformStream, checkTextEncoderStream, checkTextDecoderStream,
  checkByteLengthQueuingStrategy, checkCountQueuingStrategy, checkCryptoKey, checkSubtle, checkDurableObjectId,
  checkState, checkContext, checkObjectStub, checkQueue, checkR2Bucket, checkR2Checksums, checkR2Object, checkScheduler,
  checkHeaders, checkRequest, checkResponse, checkSetInterval, checkSetTimeout, checkStructuredClone, checkTrace,
  checkHTMLTokens, checkStubConnect, checkServiceConnect, checkWebSocket, checkWorkflowDelete, checkWorkflowInstance,
  checkWorkflowCreate, checkWorkflowBatch, checkWorkflowGet, checkWorkflowSleep, checkAi, checkNamespace,
  checkCursor, checkStorage, checkSql, checkFacetGet, checkLoaderCode, checkLoaderClass, checkLoaderTails, checkWorkflowSubscribe,
  checkRpcPromise, checkRpcProperty, checkRpcHandle,
  checkEmailMessage, checkSendEmail, checkRateLimit, checkVersion, checkAnalytics, checkMtls,
  checkDigestStream, checkWithEnv,
];

// What does not conform yet, sorted: names with what is missing.
// AbortController: its event target is not generic over an event map.
// AbortSignal: same Event mismatch as AbortController.
// Ai: run returns model-dependent data as unknown. Search, WebSockets and batch jobs are missing.
// clearInterval: does not take null.
// clearTimeout: does not take null.
// CloseEvent: missing returnValue/srcElement/isTrusted/cancelBubble.
// console: only log/info/debug/warn/error; Cloudflare also has assert/clear/count/debug/table/time/....
// CustomEvent: detail is unknown; Cloudflare's is generic.
// D1Database: exec takes any SQL.
// D1PreparedStatement: bind takes unknown; first/raw/all answer unknown rows; success is boolean, not true.
// DOMException: legacy codes also sit on the prototype, which Cloudflare omits.
// DurableObject: instances lack fetch (subclasses add it); ctx is BLADE's own.
// DurableObjectNamespace: get and getByName return BLADE’s own stub.
// DurableObjectState: storage and WebSockets have different types. Facets return BLADE’s own fetcher.
// DurableObjectStub: fetch takes string | Request; Socket uses BLADE streams; RPC methods are per-class and untyped.
// ErrorEvent: message/filename/lineno/colno/error are unknown or loosely typed.
// Event: target, currentTarget and srcElement may be null.
// EventTarget: not generic over an event map; listeners are loosely typed.
// ExecutionContext: no mapVirtualHost, tracing or abort.
// fetch: Request, URL and Response have BLADE’s own types.
// Fetcher: the assets binding has fetch with BLADE's Request and Response, and no connect.
// Headers: forEach passes the local Headers type, which lacks the legacy getAll method.
// File: name/lastModified are loosely typed.
// FormData: names/values are unknown; no other methods differ.
// HTMLRewriter: transform and the content accepted by Element, EndTag and TextChunk use BLADE's
// Response and ReadableStream. Cloudflare's Response lacks BLADE's required Symbol.toStringTag.
// KVNamespace: get answers unknown, not string | null; keys and options are loosely typed.
// MessageEvent: data/origin/ports are unknown or loosely typed.
// performance: only timeOrigin/now; Cloudflare also has toJSON and the rest.
// Queue: send/sendBatch take unknown bodies and loose options.
// R2Bucket: get and put lack the overloads for unconditional requests.
// R2ObjectBody: body and json have the types of BLADE’s Response.
// Request: cf is unknown, the signal and body use the runtime’s own types.
// Response: no extra init fields; webSocket is BLADE's own.
// RpcStub: no nominal brand or static mapping of the target's methods and getters.
// RpcTarget: lacks Cloudflare's nominal type brand.
// ScheduledController: cron/scheduledTime are unknown; no CF base fields.
// SqlStorageCursor: Cloudflare's is generic; rows are unknown.
// TextDecoder: missing encoding/fatal/ignoreBOM; label/options loosely typed.
// TextEncoder: missing encodeInto/encoding.
// URL: only href; Cloudflare also has canParse/parse/createObjectURL/revokeObjectURL.
// URLSearchParams: missing size/append/delete/get and the rest; init is not an iterable of iterables.
// WebSocket: event handlers use BLADE events and loosely typed listeners.
// WebSocketPair: indexed ends with BLADE's server class.
// WorkerLoader: entrypoints support fetch and RPC. No streaming tails or per-entrypoint overrides.
// Workflow: createBatch accepts the array form. Subscriptions cover status transitions only.
// WorkflowEntrypoint: no nominal RPC brand. Step results are unknown rather than generic.
// queueMicrotask: takes TimerFn; Cloudflare takes Function.
// subtle: exportKey can return a loose JsonWebKey without a typed kty. Named curves are checked at runtime.
// crypto: a plain object, not a Crypto instance; getRandomValues takes any view.
