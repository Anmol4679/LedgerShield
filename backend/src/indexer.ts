import { setTimeout as pause } from "node:timers/promises";
import type { Pool } from "pg";
import { decodeBlock, LedgerInvariantError } from "./block-decoder.js";
import { connectReader, ledgerHeight } from "./fabric.js";
import { checkpoint, projectBlock } from "./projection.js";

function errorCode(error: unknown): string {
  return typeof error === "object" && error && "code" in error ? String(error.code) : "";
}

export async function runIndexer(pool: Pool, signal: AbortSignal, once = false): Promise<void> {
  let backoff = 250;
  for (;;) {
    if (signal.aborted) return;
    let connection: Awaited<ReturnType<typeof connectReader>> | undefined;
    let closeStream: (() => void) | undefined;
    const abort = () => { closeStream?.(); connection?.close(); };
    signal.addEventListener("abort", abort, { once: true });
    try {
      const next = BigInt((await checkpoint(pool)).next_block);
      connection = await connectReader();
      const height = await ledgerHeight(connection);
      if (next > height) throw new LedgerInvariantError("Checkpoint is beyond the Fabric ledger height");
      if (signal.aborted || (once && height === 0n)) return;
      // Re-deliver the last committed block to confirm the stream is on the expected history.
      const stream = await connection.network.getBlockEvents({ startBlock: next > 0n ? next - 1n : next });
      closeStream = () => stream.close();
      if (signal.aborted) return;
      for await (const block of stream) {
        if (signal.aborted) return;
        const decoded = decodeBlock(block);
        if (await projectBlock(pool, decoded) === "indexed") backoff = 250;
        if (once && decoded.number + 1n >= height) {
          console.log(`Projection caught up through Fabric block ${decoded.number}.`);
          return;
        }
      }
      if (!signal.aborted) console.warn("Fabric stream ended. Resuming from the checkpoint.");
    } catch (error) {
      if (signal.aborted) return;
      const code = errorCode(error);
      if (error instanceof LedgerInvariantError || /^(22|23|28|3D|42)/.test(code)) {
        throw new LedgerInvariantError(error instanceof LedgerInvariantError ? error.message : `Projection requires attention (SQLSTATE ${code}).`);
      }
      console.warn("Indexer connection or transaction interrupted. Resuming from the durable checkpoint.");
    } finally {
      signal.removeEventListener("abort", abort);
      closeStream?.();
      connection?.close();
    }
    await pause(backoff, undefined, { signal }).catch((error) => {
      if (!signal.aborted) throw error;
    });
    backoff = Math.min(backoff * 2, 5_000);
  }
}
