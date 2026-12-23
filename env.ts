import envvar from "env-var";

export const LOGLEVEL = envvar
  .get("LOGLEVEL")
  .default("silent")
  .asEnum(["info", "silent"]);

export const QUEUE_POLL_INTERVAL = envvar
  .get("QUEUE_POLL_INTERVAL")
  .default(100)
  .asIntPositive();

// The minimum number of milliseconds between the end of a query or insert on
// the triplestore and the start of the next one, to spread the load
export const SLEEP_BETWEEN_QUERIES = envvar
  .get("SLEEP_BETWEEN_QUERIES")
  .default(1000)
  .asIntPositive();

// How many levels deep shapes can be nested
export const MAX_SHAPE_DEPTH = envvar
  .get("MAX_SHAPE_DEPTH")
  .default(10)
  .asIntPositive();

// Whether reports also hold a result for each passed validation, with severity
// shn:Debug, and resources that conform get a report too
export const REPORT_DEBUG_RESULTS = envvar
  .get("REPORT_DEBUG_RESULTS")
  .default("false")
  .asBool();

// The cron expression of the periodic validation of the resources the rules
// target, e.g. "0 2 * * *". Without it, resources are only validated on delta
// messages.
export const CRON_PATTERN = envvar.get("CRON_PATTERN").asString();

// The number of resources a rule selects at a time for the full validation
export const TARGET_BATCH_SIZE = envvar
  .get("TARGET_BATCH_SIZE")
  .default(100)
  .asIntPositive();

// Whether to skip the validation of every resource the rules target when the
// service starts
export const DISABLE_INITIAL_VALIDATION = envvar
  .get("DISABLE_INITIAL_VALIDATION")
  .default("true")
  .asBool();

export const ENABLE_TEST_API = envvar
  .get("ENABLE_TEST_API")
  .default("false")
  .asBool();
