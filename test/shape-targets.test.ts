import { QueryEngine } from "@comunica/query-sparql-rdfjs-lite";
import type { DatasetCore } from "@rdfjs/types";
import { Readable } from "node:stream";
import rdf from "rdf-ext";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { VALIDATION_SHAPE_PREDICATE } from "../constants";
import { resourceExists } from "../lib/resource-retrieval";
import { initRules, matchingFocusNodes } from "../lib/rules";
import { generateFocusNodeQuery } from "../lib/sparql-generation";
import { validateResource, validateShape } from "../lib/validation";
import {
  getValidationShape,
  initValidationShapes,
} from "../lib/validation-shapes";
import { readFile } from "../util/config";
import { insertContentInDataset } from "../util/rdf-ext-helpers";
import { ex } from "./helpers";
import { store } from "./store";

vi.mock("@lblod/mu-auth-sudo", async () => ({
  querySudo: (await import("./store")).runOnStore,
}));

// VALIDATE_ONLY_ONCE as the tests set it
const settings = vi.hoisted(() => ({ validateOnlyOnce: true }));
vi.mock("../env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../env")>()),
  get VALIDATE_ONLY_ONCE() {
    return settings.validateOnlyOnce;
  },
}));

const FIXTURES = "test/fixtures/shape-targets/";

async function loadFixture(name: string, dataset) {
  return insertContentInDataset(await readFile(FIXTURES + name), dataset);
}

// The rules, for the queries generated from them
let rules: DatasetCore;
const data = rdf.dataset();

// Loaded once: loading the rules again would add their blank nodes again
beforeAll(async () => {
  // The rules link to the validation shapes, which are checked to be loaded
  await initValidationShapes(FIXTURES + "validation-shapes/");
  rules = await initRules(FIXTURES + "rules/");
  await loadFixture("data.ttl", data);
});

describe("generateFocusNodeQuery", () => {
  // The focus nodes the query generated for a rule selects in the data, in
  // the order of the query
  async function selectedFocusNodes(rule: string, options = {}) {
    const query = generateFocusNodeQuery(rules, ex(rule), {
      limit: 10,
      ...options,
    });
    const bindings = await (
      await new QueryEngine().queryBindings(query, {
        sources: [{ match: (...args) => Readable.from(data.match(...args)) }],
      })
    ).toArray();
    return bindings.map((binding) => binding.get("focusNode").value);
  }

  test.each([
    {
      name: "sh:targetClass, of a superclass as well",
      rule: "DocumentRule",
      expected: ["document", "report"],
    },
    {
      name: "sh:targetNode",
      rule: "NodeTargetRule",
      expected: ["session"],
    },
    {
      name: "sh:targetSubjectsOf",
      rule: "SubjectsOfRule",
      expected: ["session", "sessionWithoutDocument"],
    },
    {
      name: "sh:targetObjectsOf",
      rule: "ObjectsOfRule",
      expected: ["document"],
    },
    {
      name: "a SPARQL-based target",
      rule: "SessionRule",
      expected: ["session", "sessionWithoutDocument"],
    },
    {
      name: "a SPARQL-based target with declared prefixes",
      rule: "DeclaredPrefixesRule",
      expected: ["session", "sessionWithoutDocument"],
    },
    {
      name: "no target: every resource",
      rule: "UntargetedRule",
      expected: [
        "audited",
        "document",
        "other",
        "report",
        "session",
        "sessionWithoutDocument",
      ],
    },
    {
      name: "nothing for a target that selects nothing",
      rule: "OtherClassRule",
      expected: [],
    },
  ])("selects the focus nodes of $name", async ({ rule, expected }) => {
    expect(await selectedFocusNodes(rule)).toEqual(expected.map(ex));
  });

  test("restricts the focus nodes to the given ones", async () => {
    const options = { focusNodes: [ex("report"), ex("other")] };
    expect(await selectedFocusNodes("DocumentRule", options)).toEqual([
      ex("report"),
    ]);
  });

  test("selects at most limit focus nodes", async () => {
    expect(await selectedFocusNodes("DocumentRule", { limit: 1 })).toEqual([
      ex("document"),
    ]);
  });

  test("applies a rule without a target to the focus nodes", async () => {
    const options = { focusNodes: [ex("other")] };
    expect(await selectedFocusNodes("UntargetedRule", options)).toEqual([
      ex("other"),
    ]);
  });
});

describe("matchingFocusNodes", () => {
  test("applies a rule without a target to the resources that conform to it", async () => {
    store.data = data;
    const rule = rdf.namedNode(ex("UntargetedRule"));
    expect(await matchingFocusNodes(rule, { limit: 10 })).toEqual([
      ex("session"),
    ]);
  });
});

function resource(name: string): DatasetCore {
  return data.match(rdf.namedNode(ex(name)));
}

describe("getValidationShape", () => {
  test("includes a property shape node shapes share", () => {
    for (const shape of ["DocumentShape", "ReportShape"]) {
      expect(
        getValidationShape(rdf.namedNode(ex(shape))).match(
          rdf.namedNode(ex("hasTitle")),
        ).size,
      ).toBeGreaterThan(0);
    }
  });
});

describe("validateShape", () => {
  test("validates against the shared property shape", async () => {
    const validReport = await validateShape(
      resource("document"),
      rdf.namedNode(ex("DocumentShape")),
      rdf.namedNode(ex("document")),
    );
    expect(validReport.conforms).toBe(true);

    const invalidReport = await validateShape(
      resource("report"),
      rdf.namedNode(ex("ReportShape")),
      rdf.namedNode(ex("report")),
    );
    expect(invalidReport.conforms).toBe(false);
  });

  test("validates against an inline property shape", async () => {
    const shape = rdf.namedNode(ex("SessionShape"));

    const validReport = await validateShape(
      resource("session"),
      shape,
      rdf.namedNode(ex("session")),
    );
    expect(validReport.conforms).toBe(true);

    const invalidReport = await validateShape(
      resource("sessionWithoutDocument"),
      shape,
      rdf.namedNode(ex("sessionWithoutDocument")),
    );
    expect(invalidReport.conforms).toBe(false);
  });
});

// The data with a report in the report graph about the resource for the shape
function withReport(data: DatasetCore, resource: string, shape: string) {
  const report = rdf.blankNode();
  const graph = rdf.namedNode(
    "http://mu.semte.ch/graphs/shacl-validation-reports",
  );
  return rdf.dataset([
    ...data,
    rdf.quad(
      report,
      rdf.namedNode("http://www.w3.org/1999/02/22-rdf-syntax-ns#type"),
      rdf.namedNode("http://www.w3.org/ns/shacl#ValidationReport"),
      graph,
    ),
    rdf.quad(
      report,
      rdf.namedNode("http://purl.org/dc/terms/subject"),
      rdf.namedNode(ex(resource)),
      graph,
    ),
    rdf.quad(
      report,
      rdf.namedNode(VALIDATION_SHAPE_PREDICATE),
      rdf.namedNode(ex(shape)),
      graph,
    ),
  ]);
}

describe("validateResource", () => {
  test("gives a report per shape the rules link to", async () => {
    store.data = resource("audited");
    const { results, errors } = await validateResource(ex("audited"));
    expect(
      results.map(({ shape, report }) => [shape.value, report.conforms]).sort(),
    ).toEqual([
      [ex("AuditedAuthorShape"), false],
      [ex("AuditedTitleShape"), true],
    ]);
    expect(errors).toEqual([]);
  });

  test("gives no reports when no rule applies to the resource", async () => {
    store.data = resource("other");
    expect(await validateResource(ex("other"))).toEqual({
      results: [],
      errors: [],
      skipped: [],
    });
  });

  test("skips a shape with a report about the resource", async () => {
    store.data = withReport(
      resource("audited"),
      "audited",
      "AuditedAuthorShape",
    );
    const { results, errors, skipped } = await validateResource(ex("audited"));
    expect(results.map(({ shape }) => shape.value)).toEqual([
      ex("AuditedTitleShape"),
    ]);
    expect(skipped.map((shape) => shape.value)).toEqual([
      ex("AuditedAuthorShape"),
    ]);
    expect(errors).toEqual([]);
  });

  test("validates again without VALIDATE_ONLY_ONCE", async () => {
    store.data = withReport(
      resource("audited"),
      "audited",
      "AuditedAuthorShape",
    );
    settings.validateOnlyOnce = false;
    try {
      const { results, skipped } = await validateResource(ex("audited"));
      expect(results.map(({ shape }) => shape.value).sort()).toEqual([
        ex("AuditedAuthorShape"),
        ex("AuditedTitleShape"),
      ]);
      expect(skipped).toEqual([]);
    } finally {
      settings.validateOnlyOnce = true;
    }
  });
});

describe("resourceExists", () => {
  test("finds no resource that doesn't exist", async () => {
    store.data = rdf.dataset();
    expect(await resourceExists(ex("unknown"))).toBe(false);
  });
});
