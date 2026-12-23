import * as fs from "node:fs/promises";
import bodyParser from "body-parser";
import { CronJob } from "cron";
import { app, errorHandler } from "mu";
import NamedNodeExt from "rdf-ext/lib/NamedNode.js";
import rdf from "rdf-ext";
import { validateTargetedResources } from "./lib/batch";
import { REPORTS_DIR, insertReport, writeReportFile } from "./lib/report";
import { resourceExists } from "./lib/resource-retrieval";
import { validateResource } from "./lib/validation";
import { initRules } from "./lib/rules";
import { initValidationShapes } from "./lib/validation-shapes";
import { listUniqueSubjects } from "./util/delta-message";
import { logInfo } from "./util/log";
import * as env from "./env";
import { SubjectQueue } from "./queue";

const subjectQueue = new SubjectQueue(handleResource);

// Whether a run of the validation of every targeted resource is busy
let validatingAll = false;

(async function startup() {
  await fs.mkdir(REPORTS_DIR, { recursive: true });
  await initValidationShapes();
  // The rules link to the validation shapes, which are checked to be loaded
  await initRules();

  if (env.CRON_PATTERN) {
    CronJob.from({
      cronTime: env.CRON_PATTERN,
      onTick: validateAllTargetedResources,
      // A run that is due while the previous one is busy is skipped
      waitForCompletion: true,
      start: true,
    });
    logInfo(`Periodic validation scheduled: ${env.CRON_PATTERN}`);
  }

  // Not awaited: the service handles delta messages during the run
  if (!env.DISABLE_INITIAL_VALIDATION) validateAllTargetedResources();
})();

/*
 * Validates every resource the rules target, a batch at a time: on the cron
 * pattern, on startup unless DISABLE_INITIAL_VALIDATION, or through the test
 * API. One run at a time: a run started while another is busy is skipped. The
 * run is separate from the queue of the delta messages, so a run and a delta
 * message can each be validating a resource at the same time.
 */
async function validateAllTargetedResources() {
  if (validatingAll) {
    logInfo("Full validation skipped: the previous run is still busy");
    return;
  }
  validatingAll = true;
  const start = Date.now();
  logInfo("Full validation started");
  try {
    const count = await validateTargetedResources((uri) =>
      handleResource(new NamedNodeExt(uri)),
    );
    const seconds = Math.round((Date.now() - start) / 1000);
    logInfo(`Full validation of ${count} resources done in ${seconds}s`);
  } catch (error) {
    console.error("\n>> ERROR: Full validation failed:", error);
  } finally {
    validatingAll = false;
  }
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

  const { results, errors, skipped } = await validateResource(namedNode.value);

  for (const { shape, report } of results) {
    // With REPORT_DEBUG_RESULTS, a resource that conforms gets its report of
    // passed validations too
    if (!report.conforms || env.REPORT_DEBUG_RESULTS) {
      await writeReportFile(report, shape);
    }

    // NOTE (24/11/2026): While processing the report for insertion, its
    // dataset may be modified.  Therefore, the report should be written to
    // a file before inserting it in the triplestore.
    await insertReport(report, namedNode, shape);

    if (report.conforms) {
      logInfo(`Resource ${namedNode} conforms to ${shape.value}`);
    } else {
      logInfo(
        `Resource ${namedNode} doesn't conform to ${shape.value}, see report for result`,
      );
    }
  }
  for (const shape of skipped) {
    logInfo(
      `Resource ${namedNode} already has a report for ${shape.value}, skipped`,
    );
  }
  for (const { shape, error } of errors) {
    console.error(
      `\n>> ERROR: Validation of ${namedNode} against ${shape.value} failed:`,
      error,
    );
  }
  if (results.length || errors.length || skipped.length) {
    logInfo(
      `Validated ${namedNode} against ${results.length} shape(s)` +
        (errors.length ? `, failed for ${errors.length} shape(s)` : "") +
        (skipped.length ? `, skipped ${skipped.length} shape(s)` : ""),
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

  app.get("/test/validate-all", async function (_req, res) {
    if (validatingAll) {
      res.status(409).send("A full validation is already running").end();
      return;
    }
    // Not awaited: a run can take long
    validateAllTargetedResources();
    res
      .send("Started the full validation, see logs and/or reports for results")
      .end();
  });
}

app.use(errorHandler);
