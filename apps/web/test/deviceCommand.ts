import type { AtomCommand, AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { vi } from "vite-plus/test";

// Keep useAtomCommand and the runtime's failure conversion in the test. Only replace
// the command's server operation, which needs a desktop owner outside this browser.
export function answerDeviceCommand<W, A, E>(
  command: AtomCommand<W, A, E>,
  answer: (input: W) => Promise<AtomCommandResult<A, E>>,
) {
  return vi
    .spyOn(command, "run")
    .mockImplementation((_registry, input) =>
      Effect.promise(() => answer(input)).pipe(
        Effect.flatMap((result) =>
          result._tag === "Success" ? Effect.succeed(result.value) : Effect.failCause(result.cause),
        ),
      ),
    );
}
