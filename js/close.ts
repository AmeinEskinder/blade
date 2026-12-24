// The names a program sees beyond the VM's own. This list and the one below it must match.
const _globals = {
  console, crypto, performance, fetch, Request, Response, Blob, File, FormData, CryptoKey,
  WebSocket, WebSocketPair, WebSocketRequestResponsePair,
  setTimeout, setInterval, clearTimeout, clearInterval, scheduler, queueMicrotask,
  Event, EventTarget, CustomEvent, MessageEvent, CloseEvent, ErrorEvent, DOMException, AbortController, AbortSignal,
  ReadableStream, WritableStream, TransformStream, CountQueuingStrategy, ByteLengthQueuingStrategy,
  TextEncoderStream, TextDecoderStream, FixedLengthStream, IdentityTransformStream,
  CompressionStream, DecompressionStream,
  navigator: _navigator, globalThis: _globalThis, self: _globalThis,
};
_defineGlobals(_globals);
return { start: _start, globals: _globals, startNode: _startNode, runMain: _runMain };
})();
const {
  console, crypto, performance, fetch, Request, Response, Blob, File, FormData, CryptoKey,
  WebSocket, WebSocketPair, WebSocketRequestResponsePair,
  setTimeout, setInterval, clearTimeout, clearInterval, scheduler, queueMicrotask,
  Event, EventTarget, CustomEvent, MessageEvent, CloseEvent, ErrorEvent, DOMException, AbortController, AbortSignal,
  ReadableStream, WritableStream, TransformStream, CountQueuingStrategy, ByteLengthQueuingStrategy,
  TextEncoderStream, TextDecoderStream, FixedLengthStream, IdentityTransformStream,
  CompressionStream, DecompressionStream,
  navigator, globalThis, self,
} = __runtime.globals;
