import * as env from "../env";
import { listRules, selectedFocusNodes } from "./rules";

/*
 * Validates every resource the rules target, one resource after the other:
 * handle validates a resource. A resource several rules target is handled
 * once per run. Returns the number of resources handled.
 */
export async function validateTargetedResources(
  handle: (uri: string) => Promise<void>,
  batchSize = env.TARGET_BATCH_SIZE,
): Promise<number> {
  const uris = await listTargetedResources(batchSize);
  for (const uri of uris) {
    // A failing resource doesn't stop the run
    try {
      await handle(uri);
    } catch (error) {
      console.error(`\n>> ERROR: Periodic validation of ${uri} failed:`, error);
    }
  }
  return uris.size;
}

/*
 * The distinct resources the rules target, selected a page of batchSize
 * resources of a rule at a time
 */
async function listTargetedResources(batchSize: number): Promise<Set<string>> {
  const uris = new Set<string>();
  const rules = listRules();
  for (const rule of rules) {
    let offset = 0;
    let page: Set<string>;
    do {
      page = await selectedFocusNodes(rule, { limit: batchSize, offset });
      for (const uri of page) uris.add(uri);
      offset += batchSize;
      // A shorter page is the last one
    } while (page.size === batchSize);
  }
  return uris;
}
