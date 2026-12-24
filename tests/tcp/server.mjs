// Local TCP and TLS test servers for tests/tcp. Prints JSON ports on stdout.
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import tls from "node:tls";

const certFile = process.argv[2];
const keyFile = process.argv[3];
const hasTls = Boolean(certFile && keyFile);
const tlsOpts = hasTls ? { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) } : null;

const servers = [];
const listen = (srv) => new Promise((resolve) => {
  servers.push(srv);
  srv.listen(0, "127.0.0.1", () => resolve(srv.address().port));
});

// 1. Echo server.
const echoSrv = net.createServer((sock) => {
  sock.on("error", () => {});
  sock.pipe(sock);
});

// 2. Half-close server: reads until client FIN, answers "eof:<bytes>", then closes.
const halfSrv = net.createServer((sock) => {
  sock.on("error", () => {});
  let total = 0;
  sock.on("data", (d) => { total += d.length; });
  sock.on("end", () => { sock.end("eof:" + total); });
});

// 3. Slow-reader server: reads slowly, then sends back total bytes received.
const slowReadSrv = net.createServer((sock) => {
  sock.on("error", () => {});
  let total = 0;
  sock.pause();
  const pull = () => {
    const chunk = sock.read(16384);
    if (chunk) total += chunk.length;
    if (!sock.readableEnded) setTimeout(pull, 5);
  };
  sock.on("end", () => { sock.end("got:" + total); });
  setTimeout(pull, 20);
});

// 4. Reset server: destroys connection with TCP RST immediately after receiving any data.
const resetSrv = net.createServer((sock) => {
  sock.on("error", () => {});
  sock.on("data", () => { sock.resetAndDestroy(); });
});

// 5. Big-sender server: writes 1 MiB of deterministic pattern and ends.
const bigSendSrv = net.createServer((sock) => {
  sock.on("error", () => {});
  const total = 1048576;
  const chunk = Buffer.alloc(65536);
  for (let i = 0; i < chunk.length; i++) chunk[i] = i & 0xff;
  let sent = 0;
  const push = () => {
    while (sent < total) {
      const ok = sock.write(chunk);
      sent += chunk.length;
      if (!ok) {
        sock.once("drain", push);
        return;
      }
    }
    sock.end();
  };
  push();
});

// 6. Idle server (for timeout tests).
const idleSrv = net.createServer((sock) => {
  sock.on("error", () => {});
});

// 7. Direct TLS echo server.
const tlsSrv = hasTls ? tls.createServer(tlsOpts, (sock) => {
  sock.on("error", () => {});
  sock.pipe(sock);
}) : null;

// 8. STARTTLS server: expects "STARTTLS\n", replies "OK\n", upgrades to TLS, then echoes.
const startTlsSrv = hasTls ? net.createServer((sock) => {
  sock.on("error", () => {});
  let buf = "";
  const onData = (d) => {
    buf += d.toString("utf8");
    const nl = buf.indexOf("\n");
    if (nl === -1) return;
    const line = buf.slice(0, nl);
    sock.removeListener("data", onData);
    if (line === "STARTTLS") {
      sock.write("OK\n", () => {
        const tlsSock = new tls.TLSSocket(sock, { isServer: true, ...tlsOpts });
        tlsSock.on("error", () => {});
        tlsSock.pipe(tlsSock);
      });
    } else {
      sock.end("ERR\n");
    }
  };
  sock.on("data", onData);
}) : null;

// 9. WebSocket server whose answer to the upgrade comes in two parts. It takes the second protocol.
const wsSrv = net.createServer((sock) => {
  sock.on("error", () => {});
  sock.once("data", (d) => {
    const key = /sec-websocket-key: (.*)\r\n/i.exec(d.toString())[1];
    const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    sock.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: web");
    setTimeout(() => {
      sock.write(`socket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: two\r\n\r\n\x81\x02hi`, "latin1");
    }, 50);
  });
});

const ports = {
  echo: await listen(echoSrv),
  half: await listen(halfSrv),
  slowRead: await listen(slowReadSrv),
  reset: await listen(resetSrv),
  bigSend: await listen(bigSendSrv),
  idle: await listen(idleSrv),
  tls: tlsSrv ? await listen(tlsSrv) : 0,
  startTls: startTlsSrv ? await listen(startTlsSrv) : 0,
  ws: await listen(wsSrv),
};

console.log(JSON.stringify(ports));
process.on("SIGTERM", () => {
  for (const s of servers) s.close();
  process.exit(0);
});
