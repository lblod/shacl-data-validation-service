import { QueryEngine } from "@comunica/query-sparql-rdfjs-lite";
import type { DatasetCore } from "@rdfjs/types";
import { Readable } from "node:stream";
import rdf from "rdf-ext";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { validateFocusNode } from "../lib/engine";
import { getShapeData } from "../lib/resource-retrieval";
import { generateConstructQuery } from "../lib/sparql-generation";
import { ex, loadFixture } from "./helpers";
import { store } from "./store";

vi.mock("@lblod/mu-auth-sudo", async () => ({
  querySudo: (await import("./store")).runOnStore,
}));

const FIXTURES = "test/fixtures/shape-data/";
const TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";
const SUB_CLASS_OF = "http://www.w3.org/2000/01/rdf-schema#subClassOf";

describe("generateConstructQuery", () => {
  const shapes = rdf.dataset();

  // The query generated for a shape, with ex:start as focus node
  function queryFor(shape: string) {
    return generateConstructQuery(shapes, {
      shapes: [ex(shape)],
      focusNodes: [ex("start")],
    });
  }

  beforeAll(async () => {
    await loadFixture(FIXTURES, "shapes.ttl", shapes);
  });

  test.each([
    {
      name: "a predicate path",
      shape: "PredicateShape",
      expected: `CONSTRUCT {
  ?this_1 <http://example.org/label> ?label_2 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?this_1 <http://example.org/label> ?label_2 .
  }
}`,
    },
    {
      name: "an inverse path",
      shape: "InverseShape",
      expected: `CONSTRUCT {
  ?next_2 <http://example.org/next> ?this_1 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?next_2 <http://example.org/next> ?this_1 .
  }
}`,
    },
    {
      name: "a sequence path",
      shape: "SequenceShape",
      expected: `CONSTRUCT {
  ?this_1 <http://example.org/next> ?next_2 .
  ?next_2 <http://example.org/part> ?part_3 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?this_1 <http://example.org/next> ?next_2 .
    ?next_2 <http://example.org/part> ?part_3 .
  }
}`,
    },
    {
      name: "an alternative path",
      shape: "AlternativeShape",
      expected: `CONSTRUCT {
  ?this_1 ?predicate_2 ?label_3 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    VALUES ?predicate_2 { <http://example.org/label> <http://example.org/title> }
    ?this_1 ?predicate_2 ?label_3 .
  }
}`,
    },
    {
      name: "a zero-or-more path",
      shape: "ZeroOrMoreShape",
      expected: `CONSTRUCT {
  ?via_2 <http://example.org/next> ?next_3 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?this_1 <http://example.org/next>* ?via_2 .
    ?via_2 <http://example.org/next> ?next_3 .
  }
}`,
    },
    {
      name: "a one-or-more path",
      shape: "OneOrMoreShape",
      expected: `CONSTRUCT {
  ?via_2 <http://example.org/next> ?next_3 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?this_1 <http://example.org/next>* ?via_2 .
    ?via_2 <http://example.org/next> ?next_3 .
  }
}`,
    },
    {
      name: "a zero-or-one path",
      shape: "ZeroOrOneShape",
      expected: `CONSTRUCT {
  ?this_1 <http://example.org/next> ?next_2 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?this_1 <http://example.org/next> ?next_2 .
  }
}`,
    },
    {
      name: "a shape referred to with sh:node",
      shape: "NodeShape",
      expected: `CONSTRUCT {
  ?this_1 <http://example.org/next> ?next_2 .
  ?this_3 <http://example.org/next> ?next_4 .
  ?next_4 <http://example.org/part> ?part_5 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?this_1 <http://example.org/next> ?next_2 .
  }
  UNION
  {
    VALUES ?this_3 { <http://example.org/start> }
    ?this_3 <http://example.org/next> ?next_4 .
    ?next_4 <http://example.org/part> ?part_5 .
  }
}`,
    },
    {
      name: "the shapes of sh:or",
      shape: "OrShape",
      expected: `CONSTRUCT {
  ?this_1 <http://example.org/label> ?label_2 .
  ?this_3 <http://example.org/title> ?title_4 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?this_1 <http://example.org/label> ?label_2 .
  }
  UNION
  {
    VALUES ?this_3 { <http://example.org/start> }
    ?this_3 <http://example.org/title> ?title_4 .
  }
}`,
    },
    {
      name: "the shapes of sh:and",
      shape: "AndShape",
      expected: `CONSTRUCT {
  ?this_1 <http://example.org/label> ?label_2 .
  ?this_3 <http://example.org/title> ?title_4 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?this_1 <http://example.org/label> ?label_2 .
  }
  UNION
  {
    VALUES ?this_3 { <http://example.org/start> }
    ?this_3 <http://example.org/title> ?title_4 .
  }
}`,
    },
    {
      name: "the shape of sh:not",
      shape: "NotShape",
      expected: `CONSTRUCT {
  ?this_1 <http://example.org/label> ?label_2 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?this_1 <http://example.org/label> ?label_2 .
  }
}`,
    },
    {
      name: "the types and superclasses for sh:class",
      shape: "ClassShape",
      expected: `CONSTRUCT {
  ?this_1 <http://example.org/owner> ?owner_2 .
  ?this_3 <http://example.org/owner> ?owner_4 .
  ?owner_4 <${TYPE}> ?type_5 .
  ?this_6 <http://example.org/owner> ?owner_7 .
  ?owner_7 <${TYPE}> ?type_8 .
  ?via_9 <${SUB_CLASS_OF}> ?subClassOf_10 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?this_1 <http://example.org/owner> ?owner_2 .
  }
  UNION
  {
    VALUES ?this_3 { <http://example.org/start> }
    ?this_3 <http://example.org/owner> ?owner_4 .
    ?owner_4 <${TYPE}> ?type_5 .
  }
  UNION
  {
    VALUES ?this_6 { <http://example.org/start> }
    ?this_6 <http://example.org/owner> ?owner_7 .
    ?owner_7 <${TYPE}> ?type_8 .
    ?type_8 <${SUB_CLASS_OF}>* ?via_9 .
    ?via_9 <${SUB_CLASS_OF}> ?subClassOf_10 .
  }
}`,
    },
    {
      name: "all triples of a closed shape",
      shape: "ClosedShape",
      expected: `CONSTRUCT {
  ?this_1 ?predicate_2 ?object_3 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?this_1 ?predicate_2 ?object_3 .
  }
}`,
    },
    {
      name: "the values of a property pair constraint",
      shape: "PairShape",
      expected: `CONSTRUCT {
  ?this_1 <http://example.org/label> ?label_2 .
  ?this_3 <http://example.org/title> ?title_4 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?this_1 <http://example.org/label> ?label_2 .
  }
  UNION
  {
    VALUES ?this_3 { <http://example.org/start> }
    ?this_3 <http://example.org/title> ?title_4 .
  }
}`,
    },
    {
      name: "a shape with a target, which isn't used",
      shape: "LabelledClassTargetShape",
      expected: `CONSTRUCT {
  ?this_1 <http://example.org/label> ?label_2 .
} WHERE {
  {
    VALUES ?this_1 { <http://example.org/start> }
    ?this_1 <http://example.org/label> ?label_2 .
  }
}`,
    },
  ])("generates the query for $name", ({ shape, expected }) => {
    expect(queryFor(shape)).toBe(expected);
  });

  test("requires focus nodes", () => {
    expect(() =>
      generateConstructQuery(shapes, {
        shapes: [ex("PredicateShape")],
        focusNodes: [],
      }),
    ).toThrow(/focus nodes/);
  });

  test("generates no query without data to retrieve", () => {
    expect(
      generateConstructQuery(rdf.dataset(), {
        shapes: [ex("PredicateShape")],
        focusNodes: [ex("start")],
      }),
    ).toBeUndefined();
  });
});

describe("validateFocusNode", () => {
  const data = rdf.dataset();

  beforeAll(async () => {
    await loadFixture(FIXTURES, "data.ttl", data);
  });

  // The triples a generated query retrieves from the data
  async function retrieve(query: string) {
    const quads = await (
      await new QueryEngine().queryQuads(query, {
        sources: [{ match: (...args) => Readable.from(data.match(...args)) }],
      })
    ).toArray();
    return rdf.dataset(quads);
  }

  test("gives the same validation result as the full data", async () => {
    const validationShapes = rdf.dataset();
    await loadFixture(FIXTURES, "validation-shapes.ttl", validationShapes);
    const shape = rdf.namedNode(ex("PersonShape"));
    const focusNodes = [ex("validPerson"), ex("invalidPerson")];

    // The violations of the focus nodes against the shape on a dataset, as
    // sorted "focus node path constraint" strings
    async function violations(dataset: DatasetCore) {
      const reports = await Promise.all(
        focusNodes.map((focusNode) =>
          validateFocusNode(
            dataset,
            validationShapes,
            shape,
            rdf.namedNode(focusNode),
          ),
        ),
      );
      return reports
        .flatMap((report) => report.results)
        .map((result) =>
          [
            result.focusNode.value,
            result.path?.map((step) => step.predicates[0].value).join("/"),
            result.constraintComponent.value,
          ].join(" "),
        )
        .sort();
    }

    const retrieved = await retrieve(
      generateConstructQuery(validationShapes, {
        shapes: [shape],
        focusNodes,
      }),
    );
    const fullDataViolations = await violations(data);

    // ex:invalidPerson violates the shape, so there's something to compare
    expect(fullDataViolations.length).toBeGreaterThan(0);
    expect(await violations(retrieved)).toEqual(fullDataViolations);
  });

  test("doesn't validate other resources the target selects in the data", async () => {
    const validationShapes = rdf.dataset();
    await loadFixture(FIXTURES, "validation-shapes.ttl", validationShapes);
    const shape = rdf.namedNode(ex("OrganizationShape"));
    const focusNode = rdf.namedNode(ex("childOrganization"));

    const retrieved = await retrieve(
      generateConstructQuery(validationShapes, {
        shapes: [shape],
        focusNodes: [focusNode],
      }),
    );
    // The target selects the parent as well, but its name isn't retrieved
    expect(
      retrieved.match(rdf.namedNode(ex("parentOrganization")), null).size,
    ).toBeGreaterThan(0);
    expect(
      retrieved.match(
        rdf.namedNode(ex("parentOrganization")),
        rdf.namedNode(ex("name")),
      ).size,
    ).toBe(0);

    const report = await validateFocusNode(
      retrieved,
      validationShapes,
      shape,
      focusNode,
    );
    expect(report.conforms).toBe(true);
  });

  test("validates a focus node without any retrieved data", async () => {
    const validationShapes = rdf.dataset();
    await loadFixture(FIXTURES, "validation-shapes.ttl", validationShapes);
    // ex:CompanyShape requires a name
    const report = await validateFocusNode(
      rdf.dataset(),
      validationShapes,
      rdf.namedNode(ex("CompanyShape")),
      rdf.namedNode(ex("unknown")),
    );
    expect(report.conforms).toBe(false);
  });
});

/*
 * getShapeData retrieves the data to validate a resource against a shape: the
 * triples along the shape's paths, and the triples its SPARQL rules construct.
 * The tests run it on the test store and compare the retrieved triples, for a
 * shape with a SPARQL rule and for one without.
 */
describe("getShapeData", () => {
  const shapes = rdf.dataset();

  beforeAll(async () => {
    await loadFixture(FIXTURES, "validation-shapes.ttl", shapes);
    store.data = rdf.dataset();
    await loadFixture(FIXTURES, "data.ttl", store.data);
  });

  test("adds the triples the shape's SPARQL rules construct", async () => {
    // The store has only a link for ex:document; its SPARQL rule constructs
    // the source from it. Not the source of otherDocument, which has a link
    // as well.
    const data = await getShapeData(
      ex("DocumentShape"),
      ex("document"),
      shapes,
    );
    expect(data.toString()).toBe(
      "<http://example.org/document> <http://example.org/source> <http://example.org/page> .\n",
    );
  });

  test("adds nothing for a shape without SPARQL rules", async () => {
    // ex:draft links to a page too, just like ex:document. DraftShape checks
    // for a source as well, but has no SPARQL rule to construct one from the
    // link. The store has no source for ex:draft, so the data stays empty.
    const data = await getShapeData(ex("DraftShape"), ex("draft"), shapes);
    expect(data.size).toBe(0);
  });
});
