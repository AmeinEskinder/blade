interface ScheduledController {
  cron: unknown;
  scheduledTime: unknown;
  type: string;
  noRetry: () => void;
}
// The worker's side of cron triggers. Answers whether the run is over, or should be tried again.
_WORKER_EVENTS.scheduled = async (target?: unknown, cron?: unknown, scheduledTime?: unknown): Promise<boolean> => {
  if (typeof (target as { scheduled?: unknown })?.scheduled !== "function") throw new Error("The main module has no scheduled handler");
  let retry = true;
  try {
    await (target as { scheduled: (controller: ScheduledController, env: Env, ctx: WorkerContext) => unknown }).scheduled(
      { cron, scheduledTime, type: "scheduled", noRetry() { retry = false; } }, _env as Env, _workerContext);
  } catch (e) {
    console.error("Uncaught in scheduled", e);
    return !retry;
  }
  return true;
};
