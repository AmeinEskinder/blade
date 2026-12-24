// The names a program sees beyond the VM's own.
_defineGlobals({
  console, crypto, performance, fetch, Request, Response, Blob, File, FormData, CryptoKey,
  WebSocket, WebSocketPair, WebSocketRequestResponsePair,
  setTimeout, setInterval, clearTimeout, clearInterval, scheduler, queueMicrotask,
  Event, EventTarget, CustomEvent, MessageEvent, CloseEvent, ErrorEvent, DOMException, AbortController, AbortSignal,
  ReadableStream, WritableStream, TransformStream, CountQueuingStrategy, ByteLengthQueuingStrategy,
  TextEncoderStream, TextDecoderStream, FixedLengthStream, IdentityTransformStream,
  CompressionStream, DecompressionStream,
  navigator: _navigator, globalThis: _globalThis, self: _globalThis,
});
return { start: _start };
})();
