import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

/** A legacy relay needs an explicit opt-in. Never probe or download an executable by default. */
export const tunnelTransport = Config.String("T3X_TUNNEL_TRANSPORT").pipe(
  Effect.map((value) => (value === "frp" ? ("frp" as const) : ("builtin" as const))),
  Effect.orElseSucceed(() => "builtin" as const),
);
