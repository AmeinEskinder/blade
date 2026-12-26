export default {
  fetch(_, env) {
    // As if the VM were compromised. Only the cell knows which Worker sent this.
    __blade_send("{}", JSON.stringify({
      t: "req", to: "net", kind: "ai", model: "forged", id: 900001, body: true, headers: [],
    }));
    return new Response(typeof env.AI);
  },
};
