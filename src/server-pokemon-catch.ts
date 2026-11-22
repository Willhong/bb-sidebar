import { z } from "zod";
import type { ServerContext } from "./server-context";

const CATCH_TIMEOUT_MS = 30_000;

/**
 * Tells Willhong's Pokémon fork that a thread was settled by hand. The
 * Pokémon plugin rereads the shelf before awarding a catch. The integration
 * is optional: a missing plugin or a slow call never delays or fails a settle.
 */
export function createServerPokemonCatch(ctx: ServerContext) {
  const lifetime = new AbortController();
  ctx.bb.onDispose(() => lifetime.abort());

  return (threadId: string): void => {
    const send = async () => {
      await ctx.bb.sdk.plugins.callRpc({
        pluginId: "pokemon",
        method: "catchSettledThread",
        input: { threadId },
        outputSchema: z.object({ caught: z.boolean() }).strict(),
        signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(CATCH_TIMEOUT_MS)]),
      });
    };
    void send().catch((error: unknown) => {
      if (lifetime.signal.aborted) return;
      ctx.bb.log.debug(
        `Pokémon catch skipped for ${threadId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  };
}
