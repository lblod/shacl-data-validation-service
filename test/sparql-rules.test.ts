import type { DatasetCore } from "@rdfjs/types";
import { sparqlEscapeUri } from "mu";
import rdf from "rdf-ext";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { initRules, rulesForResource } from "../lib/rules";
import { generateSparqlRuleQueries } from "../lib/sparql-generation";
import { validateResource } from "../lib/validation";
import { initValidationShapes } from "../lib/validation-shapes";
import { readFile } from "../util/config";
import { insertContentInDataset } from "../util/rdf-ext-helpers";
import { ex, withoutWhitespace } from "./helpers";
import { store } from "./store";

vi.mock("@lblod/mu-auth-sudo", async () => ({
  querySudo: (await import("./store")).runOnStore,
}));

const FIXTURES = "test/fixtures/sparql-rules/";

const loadFixture = async (name: string, dataset: DatasetCore) =>
  insertContentInDataset(await readFile(FIXTURES + name), dataset);

describe("SPARQL rules", () => {
  let shapes: DatasetCore;

  beforeAll(async () => {
    // The rules link to the validation shapes, which are checked to be loaded
    shapes = await initValidationShapes(FIXTURES + "validation-shapes/");
    await initRules(FIXTURES + "rules/");
    store.data = await loadFixture("data.ttl", rdf.dataset());
  });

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

  // The conformance of a resource per validation shape its rules link to
  async function conformance(name: string) {
    const { results, errors } = await validateResource(ex(name));
    expect(errors).toEqual([]);
    return results.map(({ shape, report }) => [shape.value, report.conforms]);
  }

  test("add the triples they construct to the data before validation", async () => {
    expect(await conformance("document")).toEqual([
      [ex("DocumentShape"), true],
    ]);
  });

  test("leave the data as is for a shape without SPARQL rules", async () => {
    expect(await conformance("draft")).toEqual([[ex("DraftShape"), false]]);
  });

  test("add the triples a rule's SPARQL rules construct to check a resource against it", async () => {
    const rules = async (name: string) =>
      [...(await rulesForResource(ex(name)))].map((rule) => rule.value).sort();
    // ex:document has no source in the store, only a link
    expect(await rules("document")).toEqual([
      ex("DocumentRule"),
      ex("SourcedDocumentRule"),
    ]);
    expect(await rules("unlinkedDocument")).toEqual([ex("DocumentRule")]);
  });
});
