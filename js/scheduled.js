// The worker's side of cron triggers. Answers whether the run is over, or should be tried again.
_WORKER_EVENTS.scheduled = async (target, cron, scheduledTime) => {
  if (typeof target?.scheduled !== "function") throw new Error("The main module has no scheduled handler");
  let retry = true;
  try {
    await target.scheduled({ cron, scheduledTime, type: "scheduled", noRetry() { retry = false; } }, _env, _workerContext);
  } catch (e) {
    console.error("Uncaught in scheduled", e);
    return !retry;
  }
  return true;
};
