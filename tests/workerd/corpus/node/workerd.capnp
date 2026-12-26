# Loopback fetch needs a network service that allows private addresses.
using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "main", worker = (
      modules = [(name = "index.js", esModule = embed "index.js")],
      compatibilityDate = "2026-08-04",
      compatibilityFlags = ["nodejs_compat"],
      bindings = [(name = "HELPER", text = "__HELPER__")],
      globalOutbound = "internet",
    )),
    (name = "internet", network = (
      allow = ["127.0.0.1/32"],
      tlsOptions = (trustBrowserCas = true),
    )),
  ],
  sockets = [(name = "http", service = "main")],
);
