import { QueryEngine } from "@comunica/query-sparql-rdfjs-lite";
import type { DatasetCore } from "@rdfjs/types";
import { Readable } from "node:stream";
import { BindingType, TermType } from "../constants";

// The store the service queries, as a dataset. Tests mock querySudo with
// runOnStore:
//   vi.mock("@lblod/mu-auth-sudo", async () => ({
//     querySudo: (await import("./store")).runOnStore,
//   }));
export const store: { data?: DatasetCore } = {};

function termToBinding(term) {
  switch (term.termType) {
    case TermType.NamedNode:
      return { type: BindingType.Uri, value: term.value };
    case TermType.BlankNode:
      return { type: BindingType.BlankNode, value: term.value };
    default:
      return {
        type: BindingType.Literal,
        value: term.value,
        ...(term.language && { "xml:lang": term.language }),
        datatype: term.datatype.value,
      };
  }
}

// Answers a query as querySudo does: a CONSTRUCT as bindings of s, p and o
export async function runOnStore(query: string) {
  const sources = [
    { match: (...args) => Readable.from(store.data?.match(...args) ?? []) },
  ];
  const engine = new QueryEngine();
  // By its result: a CONSTRUCT can start with PREFIX declarations
  const result = await engine.query(query, { sources });
  if (result.resultType === "quads") {
    const quads = await (await result.execute()).toArray();
    return {
      results: {
        bindings: quads.map((quad) => ({
          s: termToBinding(quad.subject),
          p: termToBinding(quad.predicate),
          o: termToBinding(quad.object),
        })),
      },
    };
  }
  if (result.resultType !== "bindings") {
    throw new Error(`Unexpected ${result.resultType} result of ${query}`);
  }
  const bindings = await (await result.execute()).toArray();
  return {
    results: {
      bindings: bindings.map((binding) =>
        Object.fromEntries(
          [...binding].map(([variable, term]) => [
            variable.value,
            termToBinding(term),
          ]),
        ),
      ),
    },
  };
}
