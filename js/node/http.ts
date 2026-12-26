import * as http from "node:internal/http";

export const {
  METHODS, STATUS_CODES, maxHeaderSize, validateHeaderName, validateHeaderValue, Agent, globalAgent,
  IncomingMessage, OutgoingMessage, ClientRequest, Server, ServerResponse, createServer,
} = http;
export const { request, get } = http.client(globalAgent);
export default {
  METHODS, STATUS_CODES, maxHeaderSize, validateHeaderName, validateHeaderValue, Agent, globalAgent,
  IncomingMessage, OutgoingMessage, ClientRequest, Server, ServerResponse, createServer, request, get,
};
