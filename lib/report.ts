import { querySudo as query } from "@lblod/mu-auth-sudo";
import type { Term } from "@rdfjs/types";
import envvar from "env-var";
import type { NodeObject } from "jsonld";
import jsonld from "jsonld";
import { sparqlEscapeUri, uuid } from "mu";
import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import rdf from "rdf-ext";
import { VALIDATION_SHAPE_PREDICATE } from "../constants";
import { localName } from "../util/iri";
import { insertDataset } from "../util/insert";
import { getValidationShape } from "./validation-shapes";
import { shapeWithReferencedShapes } from "../util/rdf-ext-helpers";

const REPORT_GRAPH = envvar
  .get("REPORT_GRAPH")
  .default("http://mu.semte.ch/graphs/shacl-validation-reports")
  .asString();

const RESOURCE_BASE = envvar
  .get("REPORT_RESOURCE_BASE")
  .default("http://data.lblod.info/id/shacl-validation-reports/")
  .asString();

export const REPORTS_DIR = "/share/";

const MAX_REPORTS = envvar.get("MAX_REPORTS").default("100").asIntPositive();

const REPORT_FORMAT = envvar
  .get("REPORT_FORMAT")
  .default("n-triples")
  .asEnum(["n-triples", "json-ld"]);

const EXTENSIONS = { "n-triples": "nt", "json-ld": "jsonld" };

// TODO: Overlap with similar constant in rules
const PREDICATES = {
  CREATED: rdf.namedNode("http://purl.org/dc/terms/created"),
  RESULT: rdf.namedNode("http://www.w3.org/ns/shacl#result"),
  RESULT_PATH: rdf.namedNode("http://www.w3.org/ns/shacl#resultPath"),
  SOURCE_SHAPE: rdf.namedNode("http://www.w3.org/ns/shacl#sourceShape"),
  SUBJECT: rdf.namedNode("http://purl.org/dc/terms/subject"),
  TYPE: rdf.namedNode("http://www.w3.org/1999/02/22-rdf-syntax-ns#type"),
  UUID: rdf.namedNode("http://mu.semte.ch/vocabularies/core/uuid"),
  VALIDATION_SHAPE: rdf.namedNode(VALIDATION_SHAPE_PREDICATE),
};

const TYPES = {
  REPORT: rdf.namedNode("http://www.w3.org/ns/shacl#ValidationReport"),
  RESULT: rdf.namedNode("http://www.w3.org/ns/shacl#ValidationResult"),
};

/**
 * Replace each occurrence of oldTerm as subject or object by newTerm in the
 * given dataset.
 * @param oldTerm - The Term to be replaced.
 * @param newTerm - The Term to use as replacement.
 * @param dataset - The dataset in which the term should be replaced.
 * @return {Boolean} - A boolean indicating at least one occurrence oldTerm was
 *   replaced.
 */
function replaceTerm(oldTerm, newTerm, dataset) {
  let hasReplaced = false;

  // NOTE (24/11/2026): We ignore quads where subject and object are oldTerm
  // as this does not occur in validation reports.
  dataset.match(oldTerm).forEach((quad) => {
    dataset.delete(quad);
    dataset.add(rdf.quad(newTerm, quad.predicate, quad.object));
    hasReplaced = hasReplaced || true;
  });
  dataset.match(null, null, oldTerm).forEach((quad) => {
    dataset.delete(quad);
    dataset.add(rdf.quad(quad.subject, quad.predicate, newTerm));
    hasReplaced = hasReplaced || true;
  });

  return hasReplaced;
}

/**
 * Replace all occurrences of a given blank node with a new named node.  Any
 * occurrence of the given blank node as a quad's subject or object in dataset
 * is replaced with a new named node.  The provide base URI is used to create
 * the URI of the new named node.  Furthermore, a UUID quad for the new named
 * node is added to the dataset.
 * Note, since this replaces all occurrences in a dataset care should be taken
 * when calling this function when iterating over (a shallow copy) of the given
 * dataset.
 * @param blankNode - The blank node to be replaced.
 * @param baseUri - The base URI used for the replacing named node.
 * @param dataset - The dataset in which the blank node should be replace.
 * @return The named node used to replace the given blank node, nothing if no
 *   occurrence of the blank was actually replaced.
 */
function replaceBlankNode(blankNode, baseUri, dataset) {
  // Construct full URI
  const nodeUuid = uuid();
  const uri = baseUri + nodeUuid;
  const node = rdf.namedNode(uri);

  // Replace all references the the blank node
  const hasReplaced = replaceTerm(blankNode, node, dataset);

  if (hasReplaced) {
    // Add UUID triple
    dataset.add(rdf.quad(node, PREDICATES.UUID, rdf.literal(nodeUuid)));

    return node;
  }
}

/**
 * Process the shape resources starting form the given terms.  For each starting
 * term, first retrieve its shape resources as well as any linked shape
 * resource.  Second, replace all blank nodes with full URIs.
 * @param startingTerms - A list of terms to process.
 * @param baseUri - The base for the URI assigned to blank nodes.
 * @param dataset - The target dataset to which to add the processed shape
 *   resources.
 * @param inplace - If truthy, the shape resources should be retrieved from the
 *   target dataset itself.
 */
function processShapeResources(
  startingTerms,
  baseUri,
  dataset,
  inplace?: boolean,
) {
  // Gather all (referenced) shape resources
  const shapes = rdf.dataset();
  startingTerms.forEach((term) => {
    const resources = inplace
      ? shapeWithReferencedShapes(term, dataset)
      : getValidationShape(term);

    shapes.addAll(resources);
  });

  const workingDataset = inplace ? dataset : shapes;

  // Gather all blank nodes in the shape resources
  const blankNodes = rdf.termSet();
  shapes
    .filter((quad) => quad.subject.termType === "BlankNode")
    .forEach((quad) => blankNodes.add(quad.subject));

  const replacements = new Map();
  // Replace blank nodes with named nodes
  blankNodes.forEach((bnode) => {
    const namedNode = replaceBlankNode(bnode, baseUri, workingDataset);
    // NOTE (01/12/2026): If inplace is truthy the above call already replaces
    // all occurrences of bnode in the target dataset.  There is no need to keep
    // track of them.
    // If namedNode is falsy the above replaceBlankNode did not actually replace
    // anything, so no need to keep track of it.
    if (!inplace && namedNode) {
      replacements.set(bnode.value, namedNode);
    }
  });

  if (!inplace) {
    // Add all shape resources to the target dataset
    dataset.addAll(shapes);

    // Update any links to replaced blank nodes in the target dataset
    if (replacements.size > 0) {
      dataset
        .filter(
          (quad) =>
            quad.object.termType === "BlankNode" &&
            replacements.get(quad.object.value),
        )
        .forEach((quad) => {
          const replacement = replacements.get(quad.object.value);
          replaceTerm(quad.object, replacement, dataset);
        });
    }
  }
}

function processReportDataset(report, validatedResource, shape: Term) {
  // NOTE (25/11/2026): This processing modifies the report's dataset so we make
  // a clone first.
  const dataset = report.dataset.clone();

  // Replace validation report blank node with proper URI + UUID
  const validationReports = dataset.match(null, PREDICATES.TYPE, TYPES.REPORT);

  for (const validationReport of validationReports) {
    // NOTE (04/12/2026): replaceBlankNode has to return an actual named node
    // here.  Otherwise, it would mean there was not a validation.subject to
    // replace, which conflicts with the above construction of
    // validationReports.
    const reportNode = replaceBlankNode(
      validationReport.subject,
      RESOURCE_BASE + "report/",
      dataset,
    );

    // Link report to the validated resource so we can keep track of which
    // resources have been validated.
    dataset.add(rdf.quad(reportNode, PREDICATES.SUBJECT, validatedResource));
    // and to the validation shape, so the resource isn't validated against it
    // again, see hasReport
    dataset.add(rdf.quad(reportNode, PREDICATES.VALIDATION_SHAPE, shape));

    // Add report creation date triple
    const now = new Date().toISOString();
    dataset.add(
      rdf.quad(
        reportNode,
        PREDICATES.CREATED,
        rdf.literal(
          now,
          rdf.namedNode("http://www.w3.org/2001/XMLSchema#dateTime"),
        ),
      ),
    );

    // Process validation results in report
    const validationResults = dataset.filter(
      (quad) =>
        quad.subject.equals(reportNode) &&
        quad.predicate.equals(PREDICATES.RESULT),
    );

    validationResults.forEach((result) =>
      replaceBlankNode(result.object, RESOURCE_BASE + "result/", dataset),
    );

    // Process the shapes linked in the result paths
    const resultPaths = rdf.termSet();
    dataset
      .match(null, PREDICATES.RESULT_PATH)
      .forEach((quad) => resultPaths.add(quad.object));

    processShapeResources(
      resultPaths,
      RESOURCE_BASE + "result-path/",
      dataset,
      true,
    );

    // Process source shapes linked by the report's results
    const sourceShapeNodes = rdf.termSet();
    dataset
      .match(null, PREDICATES.SOURCE_SHAPE)
      .forEach((quad) => sourceShapeNodes.add(quad.object));

    processShapeResources(
      sourceShapeNodes,
      RESOURCE_BASE + "source-shape/",
      dataset,
    );
  }

  // Replace any remaining blank nodes used as subjects
  const blankNodeSubjects = rdf.termSet();
  dataset
    .filter((quad) => quad.subject.termType === "BlankNode")
    .forEach((quad) => blankNodeSubjects.add(quad.subject));
  blankNodeSubjects.forEach((bnode) =>
    replaceBlankNode(bnode, RESOURCE_BASE + "bnode/", dataset),
  );

  // Finally replace any lingering blank node objects.  For example, the object
  // of a sh:value can be a blank node.
  const blankNodeObjects = rdf.termSet();
  dataset
    .filter((quad) => quad.object.termType === "BlankNode")
    .forEach((quad) => blankNodeObjects.add(quad.object));
  blankNodeObjects.forEach((bnode) =>
    replaceBlankNode(bnode, RESOURCE_BASE + "bnode/", dataset),
  );

  return dataset;
}

export async function insertReport(report, validatedResource, shape: Term) {
  const dataset = processReportDataset(report, validatedResource, shape);

  await insertDataset(dataset, REPORT_GRAPH);
}

/*
 * Whether the report graph has a report about the resource for the validation
 * shape: the resource is then not validated against it again.
 */
export async function hasReport(uri: string, shape: Term) {
  const result = await query(`
    SELECT ?report WHERE {
      GRAPH ${sparqlEscapeUri(REPORT_GRAPH)} {
        ?report a ${sparqlEscapeUri(TYPES.REPORT.value)} ;
          ${sparqlEscapeUri(PREDICATES.SUBJECT.value)} ${sparqlEscapeUri(uri)} ;
          ${sparqlEscapeUri(VALIDATION_SHAPE_PREDICATE)} ${sparqlEscapeUri(shape.value)} .
      }
    } LIMIT 1`);
  return (result?.results.bindings.length ?? 0) > 0;
}

function timestamp() {
  return new Date().toJSON().replace(/-|T|:|\.|Z/gi, "");
}

// Removes the oldest reports beyond MAX_REPORTS. Their timestamps sort reports
// by age.
async function removeOldReports() {
  const reports = (await fs.readdir(REPORTS_DIR))
    .filter((file) => file.includes("--report"))
    .sort();
  const oldReports = reports.slice(0, -MAX_REPORTS);
  for (const report of oldReports) {
    await fs.rm(REPORTS_DIR + report);
  }
}

// A report's filename starts with a timestamp, which sorts reports by age. A
// report of a validation against a single shape is named after that shape.
// The extension is the one of the REPORT_FORMAT.
function reportFilename(shape?) {
  const extension = EXTENSIONS[REPORT_FORMAT];
  if (!shape) return `${timestamp()}--report.${extension}`;
  const name = localName(shape.value);
  return `${timestamp()}--report-${name}.${extension}`;
}

// The report object refers to its RDF factory, which can't be serialized as
// JSON. Its dataset is the SHACL validation report.
async function serializeReport(report) {
  if (REPORT_FORMAT === "json-ld") {
    return JSON.stringify(await reportJsonLd(report), null, 2);
  }
  return report.dataset.toString();
}

export async function writeReportFile(report, shape?) {
  const filename = reportFilename(shape);
  const filePath = REPORTS_DIR + filename;

  await fs.writeFile(filePath, await serializeReport(report));
  await removeOldReports();
}

// The JSON-LD context of the report: the SHACL terms by their local name,
// embedded in each JSON-LD report
const REPORT_CONTEXT = JSON.parse(
  readFileSync("config/contexts/validation-report.jsonld", "utf-8"),
)["@context"];

/*
 * The SHACL validation report as JSON-LD, with REPORT_CONTEXT embedded: the
 * report with its results (result), each with its focus node, value, path,
 * severity, source shape and constraint component, and the result messages by
 * language (resultMessage). The report is canonicalised first, so its blank
 * nodes get the same labels, and the same report gives the same JSON.
 */
async function reportJsonLd(report) {
  // RDFC-1.0, the default algorithm
  const nquads = await jsonld.canonize(report.dataset.toString(), {
    inputFormat: "application/n-quads",
    format: "application/n-quads",
  });
  const expanded = await jsonld.fromRDF(nquads, {
    format: "application/n-quads",
  });
  // The results are embedded in the report, each node once (@once, the
  // default), so a node that refers back to the report isn't embedded again
  return jsonld.frame(expanded.map(withNativeBooleans), {
    "@context": REPORT_CONTEXT,
    "@type": "sh:ValidationReport",
  });
}

const XSD_BOOLEAN = "http://www.w3.org/2001/XMLSchema#boolean";

// The node with its booleans, e.g. conforms, as JSON booleans. With
// useNativeTypes, jsonld.js also gives plain strings the type xsd:string,
// which keeps them out of the language map of resultMessage.
function withNativeBooleans(node: NodeObject): NodeObject {
  return Object.fromEntries(
    Object.entries(node).map(([key, values]) => [
      key,
      Array.isArray(values) ? values.map(nativeBoolean) : values,
    ]),
  );
}

function nativeBoolean(value) {
  const isBoolean =
    value["@type"] === XSD_BOOLEAN &&
    ["true", "false"].includes(value["@value"]);
  return isBoolean ? { "@value": value["@value"] === "true" } : value;
}
