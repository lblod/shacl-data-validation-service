import type { DatasetCore, Term } from "@rdfjs/types";
import rdf from "rdf-ext";
import * as env from "../env";
import type { ValidationReport } from "../types";
import { logInfo } from "../util/log";
import { validateFocusNode } from "./engine";
import { hasReport } from "./report";
import { rulesForResource, validationShapesOfRules } from "./rules";
import {
  getValidationShape,
  getValidationShapeData,
} from "./validation-shapes";

// Validates a resource on its data against a validation shape, with the shapes
// it refers to. With REPORT_DEBUG_RESULTS, the report also has the passed
// validations.
export async function validateShape(
  data: DatasetCore,
  shape: Term,
  focusNode: Term,
): Promise<ValidationReport> {
  return validateFocusNode(data, getValidationShape(shape), shape, focusNode, {
    debug: env.REPORT_DEBUG_RESULTS,
  });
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
