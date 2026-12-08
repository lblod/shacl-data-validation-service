import type { DatasetCore, Term } from "@rdfjs/types";
import Quad from "rdf-ext/lib/Quad";

export type Changeset = {
  inserts: Quad[];
  deletes: Quad[];
};

// A node in the data, as shacl-engine gives it
export type ResultNode = {
  term: Term;
  value: string;
};

export type ValidationResult = {
  focusNode: ResultNode;
  // The value the result is about. Not set when it isn't about a single value,
  // for example when a value is missing.
  value?: ResultNode;
  // Not set when the shape has no path
  path?: { predicates: Term[] }[];
  constraintComponent: Term;
  severity: Term;
  message: Term[];
};

export type ValidationReport = {
  conforms: boolean;
  dataset: DatasetCore;
  results: ValidationResult[];
};
