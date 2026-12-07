import * as datasetIo from "@rdfjs/io/dataset.js";
import type { DatasetCore } from "@rdfjs/types";
import rdf from "rdf-ext";
import { BindingType, PREFIXES, TermType } from "../constants";

const SHAPE_REFERENCES = ["node", "property", "qualifiedValueShape", "not"];
const SHAPE_LIST_REFERENCES = ["and", "or", "xone"];

export async function insertContentInDataset(content, dataset) {
  // TODO: make text/turtle configurable?
  // Parsed with rdf-ext, like the validation report, so their blank nodes get
  // different labels from the same counter. With another factory, the blank
  // node of a property shape could have the label of a node of the report,
  // e.g. the report itself, and its sh:sourceShape would point at that node.
  const ds = await datasetIo.fromText("text/turtle", content, {
    factory: rdf,
  });
  dataset.addAll(ds);

  return dataset;
}

// The objects of the triples in the dataset with the subject and predicate
export function getObjects(dataset, subject, predicate: string) {
  return [...dataset.match(subject, rdf.namedNode(predicate))].map(
    ({ object }) => object,
  );
}

// The items of an RDF list in the dataset, in order. Throws on a malformed
// list: a node without rdf:first, or a cycle.
export function getListItems(dataset, list) {
  const items = [];
  const visited = rdf.termSet();
  let node = list;
  while (node && node.value !== PREFIXES.rdf + "nil") {
    if (visited.has(node)) {
      throw new Error(`${list.value} is a cyclic RDF list`);
    }
    visited.add(node);
    const [first] = getObjects(dataset, node, PREFIXES.rdf + "first");
    if (!first) throw new Error(`${node.value} is not an RDF list`);
    items.push(first);
    [node] = getObjects(dataset, node, PREFIXES.rdf + "rest");
  }
  return items;
}

// The shapes the shapes refer to, e.g. with sh:node, each with the shape that
// refers to it
export function listShapeReferences(shapes: DatasetCore) {
  const references = [];
  for (const name of SHAPE_REFERENCES) {
    const quads = shapes.match(null, rdf.namedNode(PREFIXES.sh + name));
    for (const quad of quads) {
      references.push({ from: quad.subject, shape: quad.object });
    }
  }
  for (const name of SHAPE_LIST_REFERENCES) {
    const quads = shapes.match(null, rdf.namedNode(PREFIXES.sh + name));
    for (const quad of quads) {
      const members = getListItems(shapes, quad.object);
      for (const shape of members) {
        references.push({ from: quad.subject, shape });
      }
    }
  }

  return references;
}

// The validator treats a reference to a shape that isn't loaded as a shape
// without constraints, so its checks would silently never run. The description
// names the shapes in the error, e.g. "Rules".
export function checkReferencedShapes(shapes, description: string) {
  const references = listShapeReferences(shapes);
  const missing = references.filter(({ shape }) => !shapes.match(shape).size);
  if (missing.length) {
    const details = missing
      .map(({ from, shape }) => `${shape.value} (from ${from.value})`)
      .join(", ");
    throw new Error(`${description} refer to missing shapes: ${details}`);
  }
}

// A shape with the blank nodes and the named shapes it refers to, e.g. its
// sh:property shapes, which node shapes can share
export function shapeWithReferencedShapes(
  shape,
  shapes: ReturnType<typeof rdf.dataset>,
) {
  const result = rdf.dataset();
  const visited = rdf.termSet();
  const toVisit = [shape];
  while (toVisit.length) {
    const term = toVisit.pop();
    if (visited.has(term)) continue;
    visited.add(term);
    for (const quad of shapes.match(term)) {
      result.add(quad);
      if (quad.object.termType !== TermType.Literal) {
        toVisit.push(quad.object);
      }
    }
  }
  return result;
}

// TODO: This should probably be(come) part of some factory to convert SPARQL
// query results JSON to rdf-ext objects
export function toRdfExtTerm(term) {
  switch (term.type) {
    case BindingType.Uri:
      return rdf.namedNode(term.value);
    case BindingType.Literal:
    case BindingType.TypedLiteral: {
      const datatype = term.datatype && rdf.namedNode(term.datatype);
      return rdf.literal(term.value, datatype || term["xml:lang"]);
    }
    case BindingType.BlankNode:
      return rdf.blankNode(term.value);
    default:
      return term;
  }
}

export function toDataset(bindings) {
  return rdf.dataset(
    bindings.map((b) =>
      rdf.quad(
        toRdfExtTerm(b["s"]),
        toRdfExtTerm(b["p"]),
        toRdfExtTerm(b["o"]),
      ),
    ),
  );
}
