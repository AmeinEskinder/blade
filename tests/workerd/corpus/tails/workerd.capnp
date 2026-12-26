using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "observer", worker = (
      modules = [(name = "index.js", esModule = embed "index.js")],
      compatibilityDate = "2026-12-01",
      bindings = [(name = "PRODUCER", service = (name = "producer"))],
    )),
    (name = "producer", worker = (
      modules = [(name = "index.js", esModule = embed "service/index.js")],
      compatibilityDate = "2026-12-01",
      tails = [(name = "observer")],
    )),
  ],
  sockets = [(name = "http", service = "observer")],
);
