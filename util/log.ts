import * as env from "../env";

export function logInfo(message: string) {
  if (env.LOGLEVEL === "info") console.log(`\n>> INFO: ${message}`);
}
