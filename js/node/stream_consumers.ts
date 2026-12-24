// `node:stream/consumers`: all of a stream at once, in the form that is asked for.
import { Buffer } from "node:buffer";

type Chunks = AsyncIterable<unknown> | Iterable<unknown>;

export const blob = async (stream: Chunks): Promise<Blob> => {
  const chunks: BlobPart[] = [];
  for await (const chunk of stream) chunks.push(chunk as BlobPart);
  return new Blob(chunks);
};
export const arrayBuffer = async (stream: Chunks): Promise<ArrayBuffer> => (await blob(stream)).arrayBuffer();
export const buffer = async (stream: Chunks): Promise<Buffer> => Buffer.from(await arrayBuffer(stream));
export const bytes = async (stream: Chunks): Promise<Uint8Array> => new Uint8Array(await arrayBuffer(stream));
export const text = async (stream: Chunks): Promise<string> => {
  const decoder = new TextDecoder();
  let all = "";
  for await (const chunk of stream) all += typeof chunk === "string" ? chunk : decoder.decode(chunk as Uint8Array, { stream: true });
  return all + decoder.decode();
};
export const json = async (stream: Chunks): Promise<unknown> => JSON.parse(await text(stream));

export default { arrayBuffer, blob, buffer, bytes, json, text };
