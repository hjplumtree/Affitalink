import { setTimeout as delay } from "node:timers/promises";

export async function waitFor<T>(
  description: string,
  probe: () => Promise<T | false | undefined>,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  do {
    const result = await probe();
    if (result !== false && result !== undefined) return result;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}
