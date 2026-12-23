import type { DatasetCore } from "@rdfjs/types";
import { readFile } from "../util/config";
import { insertContentInDataset } from "../util/rdf-ext-helpers";

// The namespace of the example resources in the test fixtures
export const EX = "http://example.org/";

export function ex(name: string) {
  return EX + name;
}

// The query without its whitespace, to compare queries regardless of their
// layout
export function withoutWhitespace(query: string) {
  return query.replace(/\s/g, "");
}

// Adds the triples of the turtle file name in the fixtures folder to the dataset
export async function loadFixture(
  fixtures: string,
  name: string,
  dataset: DatasetCore,
) {
  return insertContentInDataset(await readFile(fixtures + name), dataset);
}
