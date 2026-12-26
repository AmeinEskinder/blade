import * as http from "node:internal/http";

export class Agent extends http.Agent {
  defaultPort = 443;
  protocol = "https:";
}
export const globalAgent = new Agent({ keepAlive: true });
export const { request, get } = http.client(globalAgent);
export const { Server, createServer } = http;
export default { Agent, globalAgent, request, get, Server, createServer };
