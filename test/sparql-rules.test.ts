import type { DatasetCore } from "@rdfjs/types";
import { sparqlEscapeUri } from "mu";
import rdf from "rdf-ext";
import { beforeAll, describe, expect, test } from "vitest";
import { generateSparqlRuleQueries } from "../lib/sparql-generation";
import { initValidationShapes } from "../lib/validation-shapes";
import { ex, withoutWhitespace } from "./helpers";

const FIXTURES = "test/fixtures/sparql-rules/";

let shapes: DatasetCore;

beforeAll(async () => {
  shapes = await initValidationShapes(FIXTURES + "validation-shapes/");
});

/*
 * generateSparqlRuleQueries gives the CONSTRUCT queries of the SPARQL rules
 * (sh:rule) of the shapes: one per rule and focus node, with $this replaced by
 * the focus node and the prefixes of sh:prefixes declared before the query.
 * The tests compare the generated queries with the expected ones, without
 * running them. They also check that it throws an error on invalid input.
 */
describe("generateSparqlRuleQueries", () => {
  test("bind $this to the focus node", () => {
    const focusNode = ex("document");
    const queries = generateSparqlRuleQueries(shapes, {
      shapes: [ex("DocumentShape")],
      focusNodes: [focusNode],
    });

    // The query of ex:sourceFromLink, with ex:document for $this
    const expected = `PREFIX ex: <http://example.org/>
        CONSTRUCT {
          ${sparqlEscapeUri(focusNode)} ex:source ?source .
        } WHERE {
          ${sparqlEscapeUri(focusNode)} ex:link ?link .
          BIND(IRI(REPLACE(STR(?link), "#.*$", "")) AS ?source)
        }`;

    // Removing all whitespace from the strings avoids we need to ensure the
    // queries are formatted/indented the same way.
    expect(queries.map(withoutWhitespace)).toEqual([
      withoutWhitespace(expected),
    ]);
  });

  test("a query for each SPARQL rule of a shape", () => {
    const queries = generateSparqlRuleQueries(shapes, {
      shapes: [ex("TitledDocumentShape")],
      focusNodes: [ex("document")],
    });
    expect(queries).toEqual([
      "CONSTRUCT { <http://example.org/document> <http://example.org/title> ?label } WHERE { <http://example.org/document> <http://example.org/label> ?label }",
      "CONSTRUCT { <http://example.org/document> <http://example.org/summary> ?abstract } WHERE { <http://example.org/document> <http://example.org/abstract> ?abstract }",
    ]);
  });

  test.each([
    {
      name: "of sh:prefixes, before the query",
      shape: "DeclaredPrefixesShape",
      expected: `PREFIX ex: <http://example.org/>
PREFIX dct: <http://purl.org/dc/terms/>
CONSTRUCT { <http://example.org/document> dct:title ?label } WHERE { <http://example.org/document> ex:label ?label }`,
    },
    {
      name: "of sh:prefixes, before PREFIX",
      shape: "MixedPrefixesShape",
      expected: `PREFIX ex: <http://example.org/>
PREFIX dct: <http://purl.org/dc/terms/> CONSTRUCT { <http://example.org/document> dct:title ?label } WHERE { <http://example.org/document> ex:label ?label }`,
    },
    {
      name: "twice, the query's own last",
      shape: "RedeclaredPrefixesShape",
      expected: `PREFIX ex: <http://example.org/>
PREFIX dct: <http://purl.org/dc/terms/>
PREFIX ex: <http://example.org/> PREFIX dct: <http://purl.org/dc/terms/> CONSTRUCT { <http://example.org/document> dct:title ?label } WHERE { <http://example.org/document> ex:label ?label }`,
    },
  ])("declare the prefixes $name", ({ shape, expected }) => {
    const queries = generateSparqlRuleQueries(shapes, {
      shapes: [ex(shape)],
      focusNodes: [ex("document")],
    });
    expect(queries).toEqual([expected]);
  });

  test.each([
    {
      name: "a SPARQL rule with sh:condition",
      shape: "ConditionShape",
      focusNode: ex("document"),
      error:
        /titleFromConditionedLabel has a sh:condition, which is not supported/,
    },
    {
      name: "a blank node as focus node",
      shape: "DocumentShape",
      focusNode: rdf.blankNode("document"),
      error: /Invalid focus node document/,
    },
    {
      name: "an invalid IRI as focus node",
      shape: "DocumentShape",
      focusNode: "not an IRI",
      error: /Invalid IRI not an IRI/,
    },
    {
      name: "a prefix with an invalid namespace",
      shape: "InvalidPrefixShape",
      focusNode: ex("document"),
      error: /Invalid IRI not an IRI/,
    },
  ])("reject $name", ({ shape, focusNode, error }) => {
    expect(() =>
      generateSparqlRuleQueries(shapes, {
        shapes: [ex(shape)],
        focusNodes: [focusNode],
      }),
    ).toThrow(error);
  });
});
