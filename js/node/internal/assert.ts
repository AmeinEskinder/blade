// The assertion core behind `node:assert` and `node:assert/strict`: the error class and the
// comparisons. Messages are built with `node:util`'s inspect, so failures read like Node's.
import { inspect } from "node:util";
import { validateFunction, validateString } from "node:internal/errors";

export interface AssertionOptions {
  message?: unknown;
  actual?: unknown;
  expected?: unknown;
  operator?: string;
  stackStartFn?: unknown;
}

export class AssertionError extends Error {
  declare code: string;
  declare actual: unknown;
  declare expected: unknown;
  declare operator: string;
  declare generatedMessage: boolean;
  constructor(messageOrOptions?: string | AssertionOptions, ...args: unknown[]) {
    // Node's second form: new AssertionError(actual, expected, message, operator, stackStartFn).
    let options: AssertionOptions;
    if (messageOrOptions !== undefined && typeof messageOrOptions !== "string") options = messageOrOptions;
    else if (args.length === 0) options = { message: messageOrOptions as string | undefined };
    else {
      options = {
        actual: messageOrOptions, expected: args[0], message: args[1] as string | undefined,
        operator: (args[2] as string) ?? "fail", stackStartFn: args[3],
      };
    }
    super(typeof options.message === "string" ? options.message : comparisonMessage(options.actual, options.expected, options.operator ?? "fail"));
    this.name = "AssertionError";
    this.code = "ERR_ASSERTION";
    this.actual = options.actual;
    this.expected = options.expected;
    this.operator = options.operator ?? "fail";
    this.generatedMessage = typeof options.message !== "string";
    if (typeof options.stackStartFn === "function" && (options.stackStartFn as Function).name !== "") {
      const stack = (this.stack ?? "").split("\n");
      const marker = (options.stackStartFn as Function).name;
      const at = stack.findIndex((line) => line.includes(marker));
      if (at > 0) this.stack = [stack[0], ...stack.slice(at + 1)].join("\n");
    }
  }
}

/// The message for a failed comparison: Node's `[Diff] Actual / Expected` tail after the headline.
export const comparisonMessage = (a: unknown, b: unknown, operator: string): string => {
  const headline = operator === "deepStrictEqual" || operator === "notDeepStrictEqual" || operator === "deepEqual" || operator === "notDeepEqual"
    ? "Expected values to be strictly deep-equal"
    : operator === "strictEqual" || operator === "notStrictEqual"
    ? "Values are not strictly equal"
    : "Values are not equal";
  return headline + ":\n\n\n[Diff] Actual / Expected\n\n\n-   " + inspect(a) + "\n+   " + inspect(b) + "\n";
};

export const failWith = (actual: unknown, expected: unknown, operator: string, stackStartFn: unknown, message?: unknown): never => {
  throw new AssertionError({
    actual, expected, operator, stackStartFn,
    message: typeof message === "string" ? message : undefined,
  });
};

export { validateFunction, validateString };
