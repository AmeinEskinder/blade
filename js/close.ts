// The names a program sees beyond the VM's own.
_defineGlobals({
  console, crypto, performance, fetch, Request, Response, Body, Blob, File, FormData, CryptoKey, caches, Cache, CacheStorage,
  reportError: _reportError,
  HTMLRewriter, WebSocket, WebSocketPair, WebSocketRequestResponsePair,
  setTimeout, setInterval, clearTimeout, clearInterval, scheduler, queueMicrotask,
  Event, EventTarget, CustomEvent, ErrorEvent, AbortController, AbortSignal: _illegalConstructor(AbortSignal), ..._webRecords,
  ReadableStream, ReadableStreamDefaultReader, ReadableStreamDefaultController,
  ReadableStreamBYOBReader, ReadableStreamBYOBRequest, ReadableByteStreamController,
  WritableStream, WritableStreamDefaultWriter, WritableStreamDefaultController,
  TransformStream, TransformStreamDefaultController, CountQueuingStrategy, ByteLengthQueuingStrategy,
  TextEncoderStream, TextDecoderStream, FixedLengthStream, IdentityTransformStream,
  CompressionStream, DecompressionStream, URLPattern, MessagePort,
  ExtendableEvent, FetchEvent, Cloudflare: _Cloudflare,
  addEventListener: _addEventListener, removeEventListener: _removeEventListener,
  self: _globalThis,
});
return _start;
})()
