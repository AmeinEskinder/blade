// The names a program sees beyond the VM's own. This list and the one below it must match.
return {
  start: _start,
  globals: {
    console, crypto, performance, fetch, Request, Response, Blob, File, FormData, CryptoKey,
    WebSocket, WebSocketPair, WebSocketRequestResponsePair,
    setTimeout, setInterval, clearTimeout, clearInterval, scheduler, queueMicrotask,
    Event, EventTarget, CustomEvent, MessageEvent, CloseEvent, ErrorEvent, DOMException, AbortController, AbortSignal,
    ReadableStream, WritableStream, TransformStream, CountQueuingStrategy, ByteLengthQueuingStrategy,
    TextEncoderStream, TextDecoderStream, FixedLengthStream, IdentityTransformStream,
  },
};
})();
const {
  console, crypto, performance, fetch, Request, Response, Blob, File, FormData, CryptoKey,
  WebSocket, WebSocketPair, WebSocketRequestResponsePair,
  setTimeout, setInterval, clearTimeout, clearInterval, scheduler, queueMicrotask,
  Event, EventTarget, CustomEvent, MessageEvent, CloseEvent, ErrorEvent, DOMException, AbortController, AbortSignal,
  ReadableStream, WritableStream, TransformStream, CountQueuingStrategy, ByteLengthQueuingStrategy,
  TextEncoderStream, TextDecoderStream, FixedLengthStream, IdentityTransformStream,
} = __runtime.globals;
