import type { DatasetCore, Term } from "@rdfjs/types";
import rdf from "rdf-ext";
import { PREFIXES } from "../constants";
import * as env from "../env";
import type { ValidationReport } from "../types";
import { logInfo } from "../util/log";
import { getObjects } from "../util/rdf-ext-helpers";
import { validateFocusNode } from "./engine";
import { hasReport } from "./report";
import { rulesForResource, validationShapesOfRules } from "./rules";
import {
  getValidationShape,
  getValidationShapeData,
} from "./validation-shapes";

/*
 * Fills the variables of the result messages (or with ? instead of $):
 * {$value} with the value of the result, and {$name} with the values the
 * value has in the data for each property the shape lists with
 * ext:messagePath, by the local name of the property, e.g. {$nameVariable}.
 * The shacl-engine only fills the parameters of the constraint.
 */
function fillMessageVariables(report, shapes, data) {
  const dataset = report.dataset;
  const resultMessage = rdf.namedNode(PREFIXES.sh + "resultMessage");

  const results = getObjects(dataset, null, PREFIXES.sh + "result");
  for (const result of results) {
    const [value] = getObjects(dataset, result, PREFIXES.sh + "value");
    if (!value) continue;
    const [shape] = getObjects(dataset, result, PREFIXES.sh + "sourceShape");
    const paths = shape
      ? getObjects(shapes, shape, PREFIXES.ext + "messagePath")
      : [];

    const variables = { value: value.value };
    for (const path of paths) {
      const name = path.value.replace(/^.*[/#]/, "");
      const values = getObjects(data, value, path.value).map(
        (term) => term.value,
      );
      // Sorted, so the message is the same for the same data
      variables[name] = values.sort().join(", ");
    }

    // An array, so the loop can replace the messages in the dataset
    const messages = getObjects(dataset, result, PREFIXES.sh + "resultMessage");
    for (const message of messages) {
      const filled = message.value.replace(
        /\{[?$](\w+)\}/g,
        (variable, name) => variables[name] ?? variable,
      );
      if (filled !== message.value) {
        dataset.delete(rdf.quad(result, resultMessage, message));
        dataset.add(
          rdf.quad(
            result,
            resultMessage,
            rdf.literal(filled, message.language || undefined),
          ),
        );
      }
    }
  }
}

// Validates a resource on its data against a validation shape, with the shapes
// it refers to. With REPORT_DEBUG_RESULTS, the report also has the passed
// validations. The variables of the result messages are filled, see
// fillMessageVariables.
export async function validateShape(
  data: DatasetCore,
  shape: Term,
  focusNode: Term,
): Promise<ValidationReport> {
  const shapes = getValidationShape(shape);
  const report = await validateFocusNode(data, shapes, shape, focusNode, {
    debug: env.REPORT_DEBUG_RESULTS,
  });
  fillMessageVariables(report, shapes, data);
  return report;
}

/*
 * Validates a resource against each validation shape the rules that apply to
 * it link to, on the data of that shape. Returns the SHACL validation report of
 * each validated shape in results, and each shape whose validation failed with
 * its error in errors. With VALIDATE_ONLY_ONCE, a shape with a report about the
 * resource in the report graph is skipped, without retrieving its data, and
 * returned in skipped. When no rule applies to the resource, that is logged
 * and all three are empty. No rule applies to a resource that doesn't exist.
 */
export async function validateResource(uri: string) {
  const focusNode = rdf.namedNode(uri);
  const results = [];
  const errors = [];
  const skipped = [];
  const rules = await rulesForResource(uri);
  if (!rules.size) {
    logInfo(`No rule applies to resource ${uri}`);
  }
  // In series: one query at a time on the store, and a failing shape doesn't
  // stop the others
  const shapes = validationShapesOfRules(rules);
  for (const shape of shapes) {
    try {
      const skipValidation =
        env.VALIDATE_ONLY_ONCE && (await hasReport(uri, shape));
      if (skipValidation) {
        skipped.push(shape);
      } else {
        const data = await getValidationShapeData(shape, uri);
        const report = await validateShape(data, shape, focusNode);
        results.push({ shape, report });
      }
    } catch (error) {
      errors.push({ shape, error });
    }
  }
  return { results, errors, skipped };
}
