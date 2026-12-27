using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = (
      modules = [(name = "worker.js", esModule = embed "worker.js")],
      compatibilityDate = "2026-11-01",
      durableObjectNamespaces = [(className = "Room", uniqueKey = "room", enableSql = true)],
      durableObjectStorage = (localDisk = "disk"),
      bindings = [(name = "ROOM", durableObjectNamespace = "Room")],
    )),
    (name = "disk", disk = (path = "set-with-directory-path", writable = true)),
  ],
  sockets = [(name = "http", address = "127.0.0.1:9301", http = (), service = "main")],
);
