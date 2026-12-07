import * as fs from "node:fs/promises";
import bodyParser from "body-parser";
import { CronJob } from "cron";
import { app, errorHandler } from "mu";
import NamedNodeExt from "rdf-ext/lib/NamedNode.js";
import rdf from "rdf-ext";
import { validateTargetedResources } from "./lib/batch";
import { REPORTS_DIR, writeReportFile } from "./lib/report";
import { resourceExists } from "./lib/resource-retrieval";
import { validateResource } from "./lib/validation";
import { initRules } from "./lib/rules";
import { initValidationShapes } from "./lib/validation-shapes";
import { listUniqueSubjects } from "./util/delta-message";
import * as env from "./env";
import { SubjectQueue } from "./queue";

const subjectQueue = new SubjectQueue(handleResource);

(async function startup() {
  await fs.mkdir(REPORTS_DIR, { recursive: true });
  await initValidationShapes();
  // The rules link to the validation shapes, which are checked to be loaded
  await initRules();

  if (env.CRON_SCHEDULE) {
    CronJob.from({
      cronTime: env.CRON_SCHEDULE,
      onTick: validateAllTargetedResources,
      // A run that is due while the previous one is busy is skipped
      waitForCompletion: true,
      errorHandler: (error) =>
        console.error("\n>> ERROR: Periodic validation failed:", error),
      start: true,
    });
    logInfo(`Periodic validation scheduled: ${env.CRON_SCHEDULE}`);
  }
})();

/*
 * Validates every resource the rules target, a batch at a time. The run is
 * separate from the queue of the delta messages, so a run and a delta message
 * can each be validating a resource at the same time.
 */
async function validateAllTargetedResources() {
  const start = Date.now();
  logInfo("Periodic validation started");
  const count = await validateTargetedResources((uri) =>
    handleResource(new NamedNodeExt(uri)),
  );
  const seconds = Math.round((Date.now() - start) / 1000);
  logInfo(`Periodic validation of ${count} resources done in ${seconds}s`);
}

app.get("/health", async function (_req, res) {
  res.send({ status: "ok" });
});

app.post(
  "/delta",
  bodyParser.json({ limit: "50mb" }),
  async function (req, res) {
    const changesets = req.body;
    const subjects = listUniqueSubjects(changesets);

    for (const subject of subjects) {
      subjectQueue.enqueue(subject);
    }

    return res.status(200).send().end();
  },
);

function logInfo(message: string) {
  if (env.LOGLEVEL === "info") console.log(`\n>> INFO: ${message}`);
}

/*
 * Validates a resource against the validation shapes of the rules that apply
 * to it. Writes a report for each validation shape it doesn't conform to, or
 * for each validation shape with REPORT_DEBUG_RESULTS. The queue calls it
 * asynchronously, so the outcome is only logged: depending on LOGLEVEL, and
 * the errors always.
 */
async function handleResource(namedNode: NamedNodeExt): Promise<void> {
  if (!(await resourceExists(namedNode.value))) {
    logInfo(`No resource found for ${namedNode}`);
    return;
  }

  const { results, errors } = await validateResource(namedNode.value);
  if (!results.length && !errors.length) {
    logInfo(`No rule applies to resource ${namedNode}`);
  }

  for (const { shape, report } of results) {
    // With REPORT_DEBUG_RESULTS, a resource that conforms gets its report of
    // passed validations too
    if (!report.conforms || env.REPORT_DEBUG_RESULTS) {
      await writeReportFile(report, shape);
    }
    if (report.conforms) {
      logInfo(`Resource ${namedNode} conforms to ${shape.value}`);
    } else {
      logInfo(
        `Resource ${namedNode} doesn't conform to ${shape.value}, see report for result`,
      );
    }
  }
  for (const { shape, error } of errors) {
    console.error(
      `\n>> ERROR: Validation of ${namedNode} against ${shape.value} failed:`,
      error,
    );
  }
  if (results.length || errors.length) {
    logInfo(
      `Validated ${namedNode} against ${results.length} shape(s)` +
        (errors.length ? `, failed for ${errors.length} shape(s)` : ""),
    );
  }
}

/*
 * Internal API, used for testing and debugging only.
 */
if (env.ENABLE_TEST_API) {
  app.get("/test/validate/:uri", async function (req, res) {
    const uri = req.params.uri;
    subjectQueue.enqueue(rdf.namedNode(uri));

    res
      .send(
        `Scheduled validation of resource ${uri}, see logs and/or report for results`,
      )
      .end();
  });
}

app.use(errorHandler);
