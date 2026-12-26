import * as Effect from "effect/Effect";
import * as HttpClientError from "effect/http/HttpClientError";
import { fetchRemoteEnvironmentDescriptor } from "../../environment/descriptor.ts";

// Probe before sending credentials. A refusal, a bad descriptor or a different
// environment is never a reason to try signing in through another route.
export const probeDevice = Effect.fn("deviceKeys.probeDevice")(function* (
  httpBaseUrl: string,
  port: number | undefined,
) {
  if (port !== undefined && Number.isInteger(port) && port > 0 && port <= 65535) {
    const transport = `http://127.0.0.1:${port}`;
    const result = yield* fetchRemoteEnvironmentDescriptor({
      httpBaseUrl: transport,
      hedge: false,
      timeoutMs: 5_000,
    }).pipe(Effect.result);
    if (result._tag === "Success") return { descriptor: result.success, transport };
    const error = result.failure;
    if (
      error._tag !== "RemoteEnvironmentAuthTimeoutError" &&
      !(
        error._tag === "RemoteEnvironmentAuthFetchError" &&
        HttpClientError.isHttpClientError(error.cause) &&
        error.cause.reason._tag === "TransportError"
      )
    )
      return yield* error;
  }
  return {
    descriptor: yield* fetchRemoteEnvironmentDescriptor({ httpBaseUrl }),
    transport: httpBaseUrl,
  };
});
