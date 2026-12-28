# Workerd's wrangler.json schema in this version has no `services`; BLADE reads
# the same fixture from wrangler.json, while workerd uses this config.
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "rpc-pipelining", worker = (
      modules = [(name = "index.js", esModule = embed "index.js")],
      compatibilityDate = "2026-12-11",
      compatibilityFlags = ["rpc_dispose_cancels_call"],
      bindings = [
        (name = "SVC", service = (name = "rpc-pipelining", entrypoint = "Local")),
        (name = "OBJ", durableObjectNamespace = "Obj"),
      ],
      durableObjectNamespaces = [
        (className = "Obj", uniqueKey = "rpc-pipelining-obj"),
      ],
      durableObjectStorage = (inMemory = void),
    )),
  ],
  sockets = [(name = "http", service = "rpc-pipelining")],
);
