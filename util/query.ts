import { querySudo } from "@lblod/mu-auth-sudo";
import { setTimeout as sleep } from "node:timers/promises";
import * as env from "../env";

// When the previous query on the triplestore ended
let previousQueryEnd = 0;

/*
 * Runs a query on the triplestore, at least SLEEP_BETWEEN_QUERIES milliseconds
 * after the previous query ended. When that time already passed, e.g. while
 * validating, the query runs at once.
 */
export async function queryWithSleep(sparql: string) {
  const wait = previousQueryEnd + env.SLEEP_BETWEEN_QUERIES - Date.now();
  if (wait > 0) await sleep(wait);
  try {
    return await querySudo(sparql);
  } finally {
    previousQueryEnd = Date.now();
  }
}
