import { queryWithSleep } from "../util/query";
import { sparqlEscapeUri } from "mu";
import type { DatasetCore } from "@rdfjs/types";
import rdf from "rdf-ext";
import { toDataset } from "../util/rdf-ext-helpers";
import {
  generateConstructQuery,
  generateSparqlRuleQueries,
} from "./sparql-generation";

export async function resourceExists(uri: string) {
  const typesData = await queryWithSleep(`SELECT DISTINCT ?type {
    ${sparqlEscapeUri(uri)} a ?type .
  }`);

  return typesData.results.bindings.length > 0;
}

/*
 * The data of a resource needed to validate it against a shape, retrieved with
 * a query generated from that shape in the shapes, e.g. the validation shapes
 * or the rules, with the triples the SPARQL rules of the shape (sh:rule)
 * construct on the store, see lib/sparql-generation.ts. The data is always
 * retrieved for a single resource. The query doesn't use the targets of the
 * shape: the rules decide which resources a validation shape validates, and
 * the targets of a rule already selected the resource.
 */
export async function getShapeData(shape, uri: string, shapes: DatasetCore) {
  const options = { shapes: [shape], focusNodes: [uri] };
  // No query for a shape without paths to retrieve the data along
  const constructQuery = generateConstructQuery(shapes, options);
  const sparqlRuleQueries = generateSparqlRuleQueries(shapes, options);
  const queries = constructQuery
    ? [constructQuery, ...sparqlRuleQueries]
    : sparqlRuleQueries;

  const data = rdf.dataset();
  // In series, like the validation of the shapes
  for (const generated of queries) {
    const result = await queryWithSleep(generated);
    data.addAll(toDataset(result?.results?.bindings ?? []));
  }
  return data;
}
