import rdf from "rdf-ext";

// The namespaces of the vocabularies the service uses, to build IRIs from,
// e.g. PREFIXES.sh + "targetClass"
export const PREFIXES = {
  dcterms: "http://purl.org/dc/terms/",
  ext: "http://mu.semte.ch/vocabularies/ext/",
  mu: "http://mu.semte.ch/vocabularies/core/",
  rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
  rdfs: "http://www.w3.org/2000/01/rdf-schema#",
  sh: "http://www.w3.org/ns/shacl#",
  xsd: "http://www.w3.org/2001/XMLSchema#",
};

// The predicates the service uses. VALIDATION_SHAPE links a rule to the
// validation shapes the resources it applies to are validated against, and a
// stored report to the validation shape it is about.
export const PREDICATES = {
  CREATED: rdf.namedNode(PREFIXES.dcterms + "created"),
  RESULT: rdf.namedNode(PREFIXES.sh + "result"),
  RESULT_PATH: rdf.namedNode(PREFIXES.sh + "resultPath"),
  SOURCE_SHAPE: rdf.namedNode(PREFIXES.sh + "sourceShape"),
  SUBJECT: rdf.namedNode(PREFIXES.dcterms + "subject"),
  TYPE: rdf.namedNode(PREFIXES.rdf + "type"),
  UUID: rdf.namedNode(PREFIXES.mu + "uuid"),
  VALIDATION_SHAPE: rdf.namedNode(PREFIXES.ext + "validationShape"),
};

// The classes the service uses
export const TYPES = {
  REPORT: rdf.namedNode(PREFIXES.sh + "ValidationReport"),
  RESULT: rdf.namedNode(PREFIXES.sh + "ValidationResult"),
};

// The term types of RDF/JS terms
export enum TermType {
  NamedNode = "NamedNode",
  BlankNode = "BlankNode",
  Literal = "Literal",
}

// The term types of SPARQL query results in JSON, with the older
// "typed-literal" some endpoints still return
export enum BindingType {
  Uri = "uri",
  Literal = "literal",
  TypedLiteral = "typed-literal",
  BlankNode = "bnode",
}
