import { querySudo, updateSudo } from "@lblod/mu-auth-sudo";
import { setTimeout as sleep } from "node:timers/promises";
import * as env from "../env";

// When the previous query or update on the triplestore ended
let previousQueryEnd = 0;

/*
 * Runs a query on the triplestore, at least SLEEP_BETWEEN_QUERIES milliseconds
 * after the previous query or update ended. When that time already passed,
 * e.g. while validating, the query runs at once.
 */
export async function queryWithSleep(sparql: string) {
  return withSleep(() => querySudo(sparql));
}

// Runs an update on the triplestore, with the same rest as queryWithSleep
export async function updateWithSleep(sparql: string) {
  return withSleep(() => updateSudo(sparql));
}

async function withSleep<T>(run: () => Promise<T>): Promise<T> {
  const wait = previousQueryEnd + env.SLEEP_BETWEEN_QUERIES - Date.now();
  if (wait > 0) await sleep(wait);
  try {
    return await run();
  } finally {
    previousQueryEnd = Date.now();
  }
}
