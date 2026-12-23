// The built-in classes by name. No class of an app can have a name with a dollar sign.
const _SYSTEM: Record<string, unknown> = {};
// The app's queue consumers and cron triggers.
let _config: AppConfig | null = null;

// Runs one of the worker's handlers, as js/bindings.ts has them, and returns what it answers.
const _callWorker = async (method: string, ...args: unknown[]): Promise<unknown> => {
  const { head, payload } = await _call((id: number) => { _sendText({ t: "req", id, to: "worker", kind: "event", method }, _encode(args)); });
  return _decode(await _textOf(head, payload));
};
