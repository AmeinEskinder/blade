export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/binding/")) {
      url.pathname = url.pathname.slice("/binding".length);
      return env.FILES.fetch(url.href, { method: request.method, headers: request.headers });
    }
    if (url.pathname === "/service") return env.OTHER.fetch("https://svc/same.txt");
    if (url.pathname === "/object") return env.ROOM.getByName("room").fetch("https://svc/same.txt");
    if (url.pathname === "/raw-private") return Response.json([
      __blade_asset("/.assetsignore"),
      __blade_asset("/_headers"),
      __blade_asset("/_redirects"),
      __blade_asset("/deep//drop.txt"),
      __blade_asset("/.envrc"),
      __blade_asset("/.git/config"),
    ]);
    if (url.pathname === "/raw") return Response.json([
      __blade_asset("/../outside"),
      __blade_asset("/../../data/part-0/alarms.sqlite"),
      __blade_asset("/../../service-assets/0/same.txt"),
      __blade_asset("/link"),
      __blade_asset("/state/part-0/alarms.sqlite"),
      __blade_asset("/same.txt\0"),
    ]);
    if (url.pathname === "/pass") return env.FILES.fetch(request);
    return new Response("worker " + request.method);
  },
};
