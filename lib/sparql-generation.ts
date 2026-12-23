import type { DatasetCore, Term } from "@rdfjs/types";
import { lex } from "@traqula/rules-sparql-1-1";
import { sparqlEscapeString, sparqlEscapeUri } from "mu";
import rdf from "rdf-ext";
import { PREFIXES, TermType } from "../constants";
import * as env from "../env";
import { localName } from "../util/iri";
import { getListItems, getObjects } from "../util/rdf-ext-helpers";

/*
 * Generates SPARQL queries from SHACL shapes:
 * - a SELECT query for the focus nodes the targets of a shape select, at most
 *   a limited number at a time, e.g. the resources a rule may apply to
 * - a CONSTRUCT query retrieving the data needed to validate given focus nodes
 *   against shapes, inspired by SHACL Play's SHACL2SPARQL
 *   (https://shacl-play.sparna.fr/play/sparql)
 * - the CONSTRUCT queries of the SPARQL rules of those shapes (sh:rule), with
 *   $this bound to the resource, to add the triples they construct to its data
 *
 * Only the SELECT query uses the targets of a shape. Starting from the given
 * focus node(s), the CONSTRUCT query follows the sh:path of its property shapes
 * and recurses into the shapes their value nodes have to conform to (sh:node,
 * sh:qualifiedValueShape, sh:and, sh:or, sh:xone, sh:not). It retrieves:
 * - the triples along the property paths, including sequence, alternative,
 *   inverse, zero-or-more, one-or-more and zero-or-one paths
 * - the rdf:type and rdfs:subClassOf* of value nodes with a sh:class constraint
 * - all triples of focus nodes of a sh:closed shape
 * - the values of the properties of sh:equals, sh:disjoint, sh:lessThan and
 *   sh:lessThanOrEqual
 *
 * Unlike SHACL Play, sh:hasValue and sh:in don't filter the retrieved values:
 * the values violating those constraints are exactly the ones the validator
 * has to see.
 *
 * Not supported: SPARQL-based constraints (sh:sparql), SPARQL-based targets
 * without a sh:select, SPARQL rules with a sh:condition and triple rules
 * (sh:TripleRule).
 */

const XSD_BOOLEAN = PREFIXES.xsd + "boolean";
const XSD_STRING = PREFIXES.xsd + "string";

const PAIR_PREDICATES = ["equals", "disjoint", "lessThan", "lessThanOrEqual"];
const LOGICAL_LIST_PREDICATES = ["and", "or", "xone"];

enum PathType {
  Predicate = "predicate",
  Sequence = "sequence",
  Alternative = "alternative",
  ZeroOrMore = "zeroOrMore",
  OneOrMore = "oneOrMore",
  ZeroOrOne = "zeroOrOne",
}

type ClosureType =
  PathType.ZeroOrMore | PathType.OneOrMore | PathType.ZeroOrOne;

type Path =
  | { type: PathType.Predicate; iri: string; inverse: boolean }
  | { type: PathType.Sequence | PathType.Alternative; paths: Path[] }
  | { type: ClosureType; path: Path };

const CLOSURE_OPERATORS: Record<ClosureType, string> = {
  [PathType.ZeroOrMore]: "*",
  [PathType.OneOrMore]: "+",
  [PathType.ZeroOrOne]: "?",
};
// The SHACL predicates of the closure paths
const CLOSURE_PATH_PREDICATES: Record<ClosureType, string> = {
  [PathType.ZeroOrMore]: PREFIXES.sh + "zeroOrMorePath",
  [PathType.OneOrMore]: PREFIXES.sh + "oneOrMorePath",
  [PathType.ZeroOrOne]: PREFIXES.sh + "zeroOrOnePath",
};

// The variable SHACL pre-binds to the focus node, e.g. in a SPARQL-based target
const THIS_VARIABLE = "this";

// A variable, by its id, which gets its name when its branch is rendered
type VariableNode = { variable: string };

// A node of a graph pattern: a variable or a constant in SPARQL syntax
type QueryNode = VariableNode | { constant: string };

// The focus node in a query for focus nodes. It isn't renamed, so it's the
// ?this the query of a SPARQL-based target selects. The targets can share it:
// each has its own branch of the UNION.
const THIS: QueryNode = { constant: `?${THIS_VARIABLE}` };

// The PREFIX declarations at the start of the query of a SPARQL-based target
const PREFIX_DECLARATION = /PREFIX\s+[^\s:]*:\s*<[^>]*>/gi;
const PROLOGUE = new RegExp(`^(?:\\s*${PREFIX_DECLARATION.source})*\\s*`, "i");

// The start of that query after its PREFIX declarations, up to its first pattern
const SELECT_THIS = /^SELECT\s+(?:DISTINCT\s+)?[?$]this\s+WHERE\s*\{/i;

// $this or ?this in the query of a SPARQL rule, which is replaced by the focus
// node as text
const THIS_REFERENCE = /[$?]this\b/g;

// Part of a query, rendered with the names of the variables of its branch
type Fragment = (name: (variable: string) => string) => string;

// Graph patterns, the triples they retrieve (CONSTRUCT template) and the node
// they end in, e.g. the value nodes of a property path
type Branch = { patterns: Fragment[]; templates: Fragment[]; end: QueryNode };

// The patterns selecting the focus nodes of a target
type Target = { select: Fragment[] };

// A target for a focus node
type CreateTarget = (focus: QueryNode, focusNodes?: Term[]) => Target;

export type SparqlGenerationOptions = {
  // The shapes to retrieve data for
  shapes: (string | Term)[];
  // The focus nodes to retrieve data for, e.g. the resource being validated,
  // whatever the targets of the shapes select
  focusNodes: (string | Term)[];
  // Graph to retrieve the data in
  graph?: string;
};

export type FocusNodeQueryOptions = {
  // Restricts the focus nodes to these nodes, e.g. the resource being
  // validated. A shape without a target applies to these nodes instead of to
  // every resource.
  focusNodes?: (string | Term)[];
  // Graph to select the focus nodes in
  graph?: string;
  // The maximum number of focus nodes to select, which is required: without
  // it, a shape would select every resource its targets select
  limit: number;
  // The number of focus nodes to skip, in the order of their IRIs, to select
  // the next ones
  offset?: number;
};

// An IRI and a language tag as SPARQL's IRIREF and LANGTAG allow them, using
// Traqula's lexer patterns
const IRIREF = new RegExp(`^${lex.patterns.iriRefPattern.source}$`);
const VALID_LANGUAGE = new RegExp(`^${lex.patterns.langTagPattern.source}$`);

function validIri(value: string) {
  if (!IRIREF.test(`<${value}>`)) throw new Error(`Invalid IRI ${value}`);
  return value;
}

function validLanguage(value: string) {
  if (!VALID_LANGUAGE.test(`@${value}`)) {
    throw new Error(`Invalid language tag ${value}`);
  }
  return value;
}

function iriToString(value: string) {
  return sparqlEscapeUri(validIri(value));
}

function literalToString(
  value: string,
  langOrDatatype?: string | { value: string },
) {
  // sparqlEscapeString keeps line breaks, which indenting the query would change
  const lexical = sparqlEscapeString(value)
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r");
  if (typeof langOrDatatype === "string") {
    return `${lexical}@${validLanguage(langOrDatatype)}`;
  }
  if (!langOrDatatype || langOrDatatype.value === XSD_STRING) return lexical;
  return `${lexical}^^${iriToString(langOrDatatype.value)}`;
}

// An RDF/JS term, e.g. of the shapes, in SPARQL syntax
function termToString(term: Term) {
  switch (term.termType) {
    case TermType.NamedNode:
      return iriToString(term.value);
    case TermType.BlankNode:
      return `_:${term.value}`;
    case TermType.Literal:
      return literalToString(term.value, term.language || term.datatype);
    default:
      throw new Error(`Unsupported term ${term.value}`);
  }
}

function nodeToString(node: QueryNode, name: (variable: string) => string) {
  return "variable" in node ? `?${name(node.variable)}` : node.constant;
}
function toTerm(value: string | Term) {
  return typeof value === "string" ? rdf.namedNode(value) : value;
}

function predicatePath(value: string): Path {
  return {
    type: PathType.Predicate,
    iri: value,
    inverse: false,
  };
}
// rdf:type/rdfs:subClassOf*, the path sh:targetClass and sh:class rely on
const TYPE_PATH: Path = {
  type: PathType.Sequence,
  paths: [
    predicatePath(PREFIXES.rdf + "type"),
    {
      type: PathType.ZeroOrMore,
      path: predicatePath(PREFIXES.rdfs + "subClassOf"),
    },
  ],
};

// Inverse paths are pushed down to their predicates, e.g. ^(p/q) is ^q/^p
function invertPath(path: Path): Path {
  switch (path.type) {
    case PathType.Predicate:
      return { ...path, inverse: !path.inverse };
    case PathType.Sequence:
      return {
        type: PathType.Sequence,
        paths: path.paths.map(invertPath).reverse(),
      };
    case PathType.Alternative:
      return { type: PathType.Alternative, paths: path.paths.map(invertPath) };
    default:
      return { type: path.type, path: invertPath(path.path) };
  }
}

function pathToString(path: Path): string {
  switch (path.type) {
    case PathType.Predicate:
      return (path.inverse ? "^" : "") + iriToString(path.iri);
    case PathType.Sequence:
      return `(${path.paths.map(pathToString).join("/")})`;
    case PathType.Alternative:
      return `(${path.paths.map(pathToString).join("|")})`;
    default:
      return `(${pathToString(path.path)})${CLOSURE_OPERATORS[path.type]}`;
  }
}

function triplePattern(
  subject: QueryNode,
  predicate: QueryNode,
  object: QueryNode,
): Fragment {
  return (name) =>
    `${nodeToString(subject, name)} ${nodeToString(predicate, name)} ${nodeToString(object, name)} .`;
}

function joinBranches(first: Branch, second: Branch): Branch {
  return {
    patterns: [...first.patterns, ...second.patterns],
    templates: [...first.templates, ...second.templates],
    end: second.end,
  };
}

// Every branch followed by every branch next creates from it
function branchProduct(branches: Branch[], next: (branch: Branch) => Branch[]) {
  return branches.flatMap((branch) =>
    next(branch).map((nextBranch) => joinBranches(branch, nextBranch)),
  );
}

function emptyBranch(end: QueryNode): Branch {
  return {
    patterns: [],
    templates: [],
    end,
  };
}

// VALUES restricting a focus node to the given focus nodes, if any
function focusNodeRestriction(
  focus: QueryNode,
  focusNodes?: Term[],
): Fragment[] {
  if (!focusNodes) return [];
  const values = focusNodes.map(termToString).join(" ");
  return [(name) => `VALUES ${nodeToString(focus, name)} { ${values} }`];
}

// A branch of a focus node restricted to the given focus nodes, if any
function restrictedBranch(focus: QueryNode, focusNodes?: Term[]): Branch {
  return {
    ...emptyBranch(focus),
    patterns: focusNodeRestriction(focus, focusNodes),
  };
}

// The focus nodes as terms. Blank nodes aren't allowed in VALUES.
function toFocusNodes(focusNodes?: (string | Term)[]) {
  const terms = focusNodes?.map(toTerm);
  const invalid = terms?.find(
    (term) =>
      term.termType !== TermType.NamedNode &&
      term.termType !== TermType.Literal,
  );
  if (invalid) throw new Error(`Invalid focus node ${invalid.value}`);
  return terms;
}

// The target of a shape without a target: every resource, i.e. every node
// with a type
function allResourcesTarget(focus: QueryNode): Target {
  return {
    select: [
      (name) =>
        `${nodeToString(focus, name)} ${pathToString(predicatePath(PREFIXES.rdf + "type"))} [] .`,
    ],
  };
}

class SparqlGenerator {
  shapes;
  variableCount = 0;

  constructor(shapes) {
    this.shapes = shapes;
  }

  // A new variable, named after the hint so the generated query stays
  // readable, e.g. ?heeftAgenda_3 for besluit:heeftAgenda. An IRI is cut to its
  // local name, without the '-' a SPARQL variable name doesn't allow, and an
  // empty name becomes 'v'. The counter makes the variable unique in the query,
  // so the name only has to be readable.
  createVariable(hint: string): VariableNode {
    const name = localName(hint, /[^A-Za-z0-9_]/g) || "v";
    return { variable: `${name}_${++this.variableCount}` };
  }

  getObjects(subject, predicate: string) {
    return getObjects(this.shapes, subject, predicate);
  }

  hasTrueValue(subject, predicate: string) {
    return this.getObjects(subject, predicate).some(
      (object) =>
        object.value === "true" && object.datatype?.value === XSD_BOOLEAN,
    );
  }

  // The path of a sh:path
  parseShaclPath(shaclPath): Path {
    if (
      shaclPath.termType === TermType.NamedNode &&
      shaclPath.value !== PREFIXES.rdf + "nil"
    ) {
      return predicatePath(shaclPath.value);
    }
    if (this.getObjects(shaclPath, PREFIXES.rdf + "first").length) {
      return {
        type: PathType.Sequence,
        paths: getListItems(this.shapes, shaclPath).map((item) =>
          this.parseShaclPath(item),
        ),
      };
    }
    const [inverse] = this.getObjects(shaclPath, PREFIXES.sh + "inversePath");
    if (inverse) return invertPath(this.parseShaclPath(inverse));
    const [alternatives] = this.getObjects(
      shaclPath,
      PREFIXES.sh + "alternativePath",
    );
    if (alternatives) {
      return {
        type: PathType.Alternative,
        paths: getListItems(this.shapes, alternatives).map((item) =>
          this.parseShaclPath(item),
        ),
      };
    }
    for (const [type, predicate] of Object.entries(CLOSURE_PATH_PREDICATES)) {
      const [path] = this.getObjects(shaclPath, predicate);
      if (path) {
        return { type: type as ClosureType, path: this.parseShaclPath(path) };
      }
    }
    throw new Error(`Unsupported SHACL path ${shaclPath.value}`);
  }

  /*
   * The branches following a path from start. Each branch ends in a fresh
   * variable for the nodes the path reaches, or in end when given.
   */
  getPathBranches(path: Path, start: QueryNode, end?: QueryNode): Branch[] {
    switch (path.type) {
      case PathType.Predicate: {
        const target = end ?? this.createVariable(path.iri);
        const predicate = { constant: iriToString(path.iri) };
        const pattern = path.inverse
          ? triplePattern(target, predicate, start)
          : triplePattern(start, predicate, target);
        return [{ patterns: [pattern], templates: [pattern], end: target }];
      }
      case PathType.Sequence:
        return path.paths.reduce(
          (branches, step, index) =>
            branchProduct(branches, (branch) =>
              this.getPathBranches(
                step,
                branch.end,
                index === path.paths.length - 1 ? end : undefined,
              ),
            ),
          [emptyBranch(start)],
        );
      case PathType.Alternative:
        return this.getAlternativeBranches(path.paths, start, end);
      case PathType.ZeroOrOne:
        return [
          this.getZeroLengthBranch(start, end),
          ...this.getPathBranches(path.path, start, end),
        ];
      case PathType.ZeroOrMore:
        return [
          this.getZeroLengthBranch(start, end),
          ...this.getOneOrMoreBranches(path.path, start, end),
        ];
      case PathType.OneOrMore:
        return this.getOneOrMoreBranches(path.path, start, end);
    }
  }

  // Predicates share a branch per direction, other alternatives have their own
  getAlternativeBranches(paths: Path[], start: QueryNode, end?: QueryNode) {
    const branches = [];
    for (const inverse of [false, true]) {
      const iris = paths.flatMap((path) =>
        path.type === PathType.Predicate && path.inverse === inverse
          ? [path.iri]
          : [],
      );
      if (iris.length) {
        branches.push(
          this.getAlternativePredicatesBranch(iris, inverse, start, end),
        );
      }
    }
    for (const path of paths) {
      if (path.type !== PathType.Predicate) {
        branches.push(...this.getPathBranches(path, start, end));
      }
    }
    return branches;
  }

  // Alternative predicates in a single branch, e.g. p|q as ?s ?predicate ?o
  // with VALUES ?predicate { p q }: the template only constructs the triple
  // matched, with the predicate it is matched with
  getAlternativePredicatesBranch(
    iris: string[],
    inverse: boolean,
    start: QueryNode,
    end?: QueryNode,
  ): Branch {
    if (iris.length === 1) {
      return this.getPathBranches(
        { type: PathType.Predicate, iri: iris[0], inverse },
        start,
        end,
      )[0];
    }
    const target = end ?? this.createVariable(iris[0]);
    const predicate = this.createVariable("predicate");
    const values = iris.map(iriToString).join(" ");
    const pattern = inverse
      ? triplePattern(target, predicate, start)
      : triplePattern(start, predicate, target);
    return {
      patterns: [
        (name) => `VALUES ${nodeToString(predicate, name)} { ${values} }`,
        pattern,
      ],
      templates: [pattern],
      end: target,
    };
  }

  // A zero length path ends in the start node itself, without patterns
  getZeroLengthBranch(start: QueryNode, end?: QueryNode): Branch {
    if (!end) return emptyBranch(start);
    return {
      patterns: [
        (name) =>
          `FILTER(sameTerm(${nodeToString(start, name)}, ${nodeToString(end, name)}))`,
      ],
      templates: [],
      end,
    };
  }

  /*
   * A step of path+ from every node path* reaches, which retrieves every triple
   * along the way. With an end, only the steps on a route to the end are
   * followed: every step has to be retrieved, not only the last one.
   */
  getOneOrMoreBranches(
    path: Path,
    start: QueryNode,
    end?: QueryNode,
  ): Branch[] {
    const via = this.createVariable("via");
    const closure: Branch = {
      patterns: [
        (name) =>
          `${nodeToString(start, name)} ${pathToString(path)}* ${nodeToString(via, name)} .`,
      ],
      templates: [],
      end: via,
    };
    if (!end) {
      return branchProduct([closure], () => this.getPathBranches(path, via));
    }
    const next = this.createVariable("next");
    const toEnd: Branch = {
      patterns: [
        (name) =>
          `${nodeToString(next, name)} ${pathToString(path)}* ${nodeToString(end, name)} .`,
      ],
      templates: [],
      end,
    };
    return branchProduct(
      branchProduct([closure], () => this.getPathBranches(path, via, next)),
      () => [toEnd],
    );
  }

  /*
   * The branches retrieving the data to validate the focus nodes against a
   * shape. visited holds the shapes being followed. Throws for a shape nested
   * deeper than MAX_SHAPE_DEPTH, or one that refers back to itself: their data
   * can't be retrieved completely, and validating on part of it would give
   * wrong results. The depth is limited because the number of branches can
   * multiply with each nested shape, so the query can grow very fast.
   */
  getShapeBranches(shape, focus: QueryNode, visited: string[]): Branch[] {
    if (visited.length >= env.MAX_SHAPE_DEPTH) {
      throw new Error(
        `${shape.value} is nested deeper than ${env.MAX_SHAPE_DEPTH} shapes (MAX_SHAPE_DEPTH), so its data can't be retrieved`,
      );
    }
    const key = `${shape.termType}:${shape.value}`;
    if (visited.includes(key)) {
      throw new Error(
        `${shape.value} refers to itself, so its data can't be retrieved`,
      );
    }
    const followed = [...visited, key];

    const [path] = this.getObjects(shape, PREFIXES.sh + "path");
    if (!path) {
      return [
        ...this.getValueNodeBranches(shape, focus, followed),
        ...this.getPairBranches(shape, focus),
        ...this.getObjects(shape, PREFIXES.sh + "property").flatMap(
          (property) => this.getShapeBranches(property, focus, followed),
        ),
      ];
    }
    return [
      ...this.getPathBranches(this.parseShaclPath(path), focus).flatMap(
        (branch) => [
          branch,
          ...branchProduct([branch], () =>
            this.getValueNodeBranches(shape, branch.end, followed),
          ),
        ],
      ),
      ...this.getPairBranches(shape, focus),
    ];
  }

  // The data the constraints on the value nodes of a shape need
  getValueNodeBranches(shape, value: QueryNode, visited: string[]): Branch[] {
    const branches = [];
    if (this.getObjects(shape, PREFIXES.sh + "class").length) {
      branches.push(...this.getPathBranches(TYPE_PATH, value));
    }
    if (this.hasTrueValue(shape, PREFIXES.sh + "closed")) {
      const predicate = this.createVariable("predicate");
      const object = this.createVariable("object");
      const pattern = triplePattern(value, predicate, object);
      branches.push({ patterns: [pattern], templates: [pattern], end: object });
    }
    const nestedShapes = [
      ...this.getObjects(shape, PREFIXES.sh + "node"),
      ...this.getObjects(shape, PREFIXES.sh + "not"),
      ...this.getObjects(shape, PREFIXES.sh + "qualifiedValueShape"),
      ...LOGICAL_LIST_PREDICATES.flatMap((logical) =>
        this.getObjects(shape, PREFIXES.sh + logical).flatMap((list) =>
          getListItems(this.shapes, list),
        ),
      ),
    ];
    for (const nestedShape of nestedShapes) {
      branches.push(...this.getShapeBranches(nestedShape, value, visited));
    }
    return branches;
  }

  // Property pair constraints compare the value nodes with the values of a
  // property of the focus node
  getPairBranches(shape, focus: QueryNode): Branch[] {
    return PAIR_PREDICATES.flatMap((pair) =>
      this.getObjects(shape, PREFIXES.sh + pair).flatMap((predicate) =>
        this.getPathBranches(predicatePath(predicate.value), focus),
      ),
    );
  }

  isClass(shape) {
    return (
      this.shapes.match(
        shape,
        rdf.namedNode(PREFIXES.rdf + "type"),
        rdf.namedNode(PREFIXES.rdfs + "Class"),
      ).size > 0
    );
  }

  // The targets of a shape
  getTargets(shape): CreateTarget[] {
    return [
      ...this.getClassTargets(shape),
      ...this.getNodeTargets(shape),
      ...this.getPropertyTargets(shape),
      ...this.getSparqlTargets(shape),
    ];
  }

  // sh:targetClass, and implicit class targets: a shape that is also a class
  getClassTargets(shape): CreateTarget[] {
    const classes = this.getObjects(shape, PREFIXES.sh + "targetClass");
    if (this.isClass(shape)) classes.push(shape);
    return classes.map((targetClass) => (focus) => ({
      select: [
        (name) =>
          `${nodeToString(focus, name)} ${pathToString(TYPE_PATH)} ${termToString(targetClass)} .`,
      ],
    }));
  }

  // sh:targetNode
  getNodeTargets(shape): CreateTarget[] {
    const nodes = this.getObjects(shape, PREFIXES.sh + "targetNode");
    if (!nodes.length) return [];
    const values = nodes.map(termToString).join(" ");
    return [
      (focus) => ({
        select: [(name) => `VALUES ${nodeToString(focus, name)} { ${values} }`],
      }),
    ];
  }

  /*
   * sh:targetSubjectsOf and sh:targetObjectsOf. These select their focus nodes
   * in a subquery, which restricts them to the given focus nodes as well, so
   * the endpoint doesn't select the focus nodes of the whole store first.
   */
  getPropertyTargets(shape): CreateTarget[] {
    const subjectsOf = this.getObjects(
      shape,
      PREFIXES.sh + "targetSubjectsOf",
    ).map((predicate) => predicatePath(predicate.value));
    const objectsOf = this.getObjects(
      shape,
      PREFIXES.sh + "targetObjectsOf",
    ).map((predicate) => invertPath(predicatePath(predicate.value)));
    return [...subjectsOf, ...objectsOf].map((path) => (focus, focusNodes) => ({
      select: [
        (name) => {
          const values = focusNodeRestriction(focus, focusNodes).map(
            (pattern) => pattern(name),
          );
          const variable = nodeToString(focus, name);
          return `{ SELECT DISTINCT ${variable} WHERE { ${[...values, ""].join(" ")}${variable} ${pathToString(path)} [] . } }`;
        },
      ],
    }));
  }

  // The SPARQL-based targets of a shape with a sh:select, whose query is split
  // in its PREFIX declarations and the SELECT after them
  getSelectQueries(shape) {
    return this.getObjects(shape, PREFIXES.sh + "target").flatMap((target) => {
      const [query] = this.getObjects(target, PREFIXES.sh + "select");
      if (!query) return [];
      const [prologue] = query.value.match(PROLOGUE);
      const select: string = query.value.slice(prologue.length);
      const prefixes: string[] = prologue.match(PREFIX_DECLARATION) ?? [];
      return [{ target, prefixes, select }];
    });
  }

  /*
   * A SPARQL-based target selects its focus nodes with a subquery, restricted
   * to the given focus nodes as well. Its query is inserted as text: it only
   * selects ?this, so its other variables can't clash with those of the query
   * around it. A line break ends a comment on its last line.
   */
  getSparqlTargets(shape): CreateTarget[] {
    return this.getSelectQueries(shape).map(
      ({ select }) =>
        (focus, focusNodes) => ({
          select: [
            (name) => {
              const values = focusNodeRestriction(focus, focusNodes).map(
                (pattern) => pattern(name),
              );
              const query = select.replace(SELECT_THIS, (start) =>
                [start, ...values].join(" "),
              );
              return `{\n${query}\n}`;
            },
          ],
        }),
    );
  }

  // The PREFIX declarations of the sh:prefixes of a SPARQL-based target or a
  // SPARQL rule (sh:prefixes/sh:declare)
  getDeclaredPrefixes(target): string[] {
    return this.getObjects(target, PREFIXES.sh + "prefixes")
      .flatMap((list) => this.getObjects(list, PREFIXES.sh + "declare"))
      .flatMap((declaration) => {
        const [prefix] = this.getObjects(declaration, PREFIXES.sh + "prefix");
        const [namespace] = this.getObjects(
          declaration,
          PREFIXES.sh + "namespace",
        );
        if (!prefix || !namespace) return [];
        return [`PREFIX ${prefix.value}: ${iriToString(namespace.value)}`];
      });
  }

  // The PREFIX declarations of the query for the focus nodes of a shape. They
  // are at the start of the query, since a subquery can't declare prefixes, so
  // the targets of a shape share them: whoever writes the targets makes sure
  // their prefixes don't clash.
  getPrologue(shape) {
    const declarations = this.getSelectQueries(shape).flatMap(
      ({ target, prefixes }) => [
        ...this.getDeclaredPrefixes(target),
        ...prefixes.map((prefix) => prefix.replace(/\s+/g, " ")),
      ],
    );
    return [...new Set(declarations)]
      .map((declaration) => `${declaration}\n`)
      .join("");
  }

  // The branches retrieving the data to validate the focus nodes against the
  // shapes, without their targets
  getDataBranches(options: SparqlGenerationOptions): Branch[] {
    const focusNodes = toFocusNodes(options.focusNodes);
    if (!focusNodes?.length) {
      throw new Error("No focus nodes to retrieve the data of");
    }
    const branches = [];
    for (const shape of options.shapes.map(toTerm)) {
      const focus = this.createVariable(THIS_VARIABLE);
      const restricted = restrictedBranch(focus, focusNodes);
      for (const branch of this.getShapeBranches(shape, focus, [])) {
        branches.push(joinBranches(restricted, branch));
      }
    }
    return branches.filter((branch) => branch.templates.length);
  }

  // The targets of a shape. A shape without a target applies to the given focus
  // nodes, or else to every resource.
  getFocusTargets(shape, focusNodes?: Term[]): Target[] {
    const targets = this.getTargets(shape);
    if (!targets.length) {
      targets.push(focusNodes ? () => ({ select: [] }) : allResourcesTarget);
    }
    return targets.map((createTarget) => createTarget(THIS, focusNodes));
  }

  // A branch per target of the shape, binding the focus nodes it selects to
  // ?focusNode
  getFocusNodeBranches(shape, options: FocusNodeQueryOptions): Branch[] {
    const focusNodes = toFocusNodes(options.focusNodes);
    const restricted = restrictedBranch(THIS, focusNodes);
    return this.getFocusTargets(shape, focusNodes).map((target) => ({
      ...restricted,
      patterns: [
        ...restricted.patterns,
        ...target.select,
        (name) => `BIND(${nodeToString(THIS, name)} AS ?focusNode)`,
      ],
    }));
  }

  /*
   * The CONSTRUCT queries of the SPARQL rules of the shapes
   * (sh:rule [ a sh:SPARQLRule ; sh:construct … ]), with $this replaced by
   * each of the focus nodes and the prefixes of sh:prefixes declared before
   * the query
   */
  getSparqlRuleQueries(options: SparqlGenerationOptions): string[] {
    const focusNodes = toFocusNodes(options.focusNodes) ?? [];
    const queries = [];
    for (const shape of options.shapes.map(toTerm)) {
      const sparqlRules = this.getObjects(shape, PREFIXES.sh + "rule");
      for (const sparqlRule of sparqlRules) {
        // TODO: reject the SPARQL rule features that aren't supported when the
        // shapes are loaded, as part of the configuration validation: triple
        // rules (sh:TripleRule), sh:order and sh:deactivated are skipped
        // silently now
        const [construct] = this.getObjects(
          sparqlRule,
          PREFIXES.sh + "construct",
        );
        if (!construct) continue;
        // Running the SPARQL rule without its condition would construct triples
        // for focus nodes it doesn't apply to.
        // TODO: also check this when the shapes are loaded, not only on
        // validation
        if (this.getObjects(sparqlRule, PREFIXES.sh + "condition").length) {
          throw new Error(
            `SPARQL rule ${sparqlRule.value} has a sh:condition, which is not supported`,
          );
        }
        const declarations = this.getDeclaredPrefixes(sparqlRule);
        for (const focusNode of focusNodes) {
          const bound = construct.value.replace(THIS_REFERENCE, () =>
            termToString(focusNode),
          );
          // The PREFIX declarations of sh:prefixes, each on its own line before
          // the query
          queries.push([...declarations, bound].join("\n"));
        }
      }
    }
    return queries;
  }
}

// Each branch gets its own variables, numbered in order of appearance
function renderBranch(branch: Branch, next: () => number) {
  const names = new Map<string, string>();
  function name(variable: string) {
    if (!names.has(variable)) {
      names.set(variable, `${variable.replace(/_\d+$/, "")}_${next()}`);
    }
    return names.get(variable);
  }
  const patterns = branch.patterns.map((pattern) => pattern(name));
  const templates = branch.templates.map((template) => template(name));
  return { patterns, templates };
}

// Branches are equal when they search for the same patterns and construct the
// same templates, whatever the numbers of their variables. Patterns and
// templates are functions, so their text is compared, with the variables of
// each branch numbered from 1.
function branchKey(branch: Branch) {
  let count = 0;
  return JSON.stringify(renderBranch(branch, () => ++count));
}

// Leaves out equal branches, e.g. the types of the value nodes of
// sh:or ( [ sh:class A ] [ sh:class B ] ). The variables are numbered across
// all branches, so no two branches share a variable.
function renderDistinctBranches(branches: Branch[]) {
  const rendered = new Map<string, ReturnType<typeof renderBranch>>();
  let count = 0;
  for (const branch of branches) {
    const key = branchKey(branch);
    if (!rendered.has(key)) {
      rendered.set(
        key,
        renderBranch(branch, () => ++count),
      );
    }
  }
  return [...rendered.values()];
}

// The UNION of the patterns of the rendered branches
function renderUnion(rendered: { patterns: string[] }[], graph?: string) {
  const indentation = graph ? "      " : "    ";
  const unions = rendered.map(({ patterns }) => {
    const body = patterns
      .map(
        (pattern) => indentation + pattern.replace(/\n/g, `\n${indentation}`),
      )
      .join("\n");
    return graph
      ? `  {\n    GRAPH ${iriToString(graph)} {\n${body}\n    }\n  }`
      : `  {\n${body}\n  }`;
  });
  return unions.join("\n  UNION\n");
}

/*
 * Generates a CONSTRUCT query retrieving the data to validate the given focus
 * nodes against the given shapes, see the top of this file. Returns undefined
 * when the shapes don't need any data.
 */
export function generateConstructQuery(
  shapes,
  options: SparqlGenerationOptions,
) {
  const sparqlGenerator = new SparqlGenerator(shapes);
  const branches = sparqlGenerator.getDataBranches(options);
  if (!branches.length) return undefined;

  const rendered = renderDistinctBranches(branches);
  const templates = [
    ...new Set(rendered.flatMap((branch) => branch.templates)),
  ];
  return `CONSTRUCT {
  ${templates.join("\n  ")}
} WHERE {
${renderUnion(rendered, options.graph)}
}`;
}

/*
 * Generates the CONSTRUCT queries of the SPARQL rules of the given shapes, with
 * $this replaced by each of the focus nodes. Run on the store, they construct the
 * triples to add to the data before validation, e.g. to repair data the shapes
 * would otherwise reject. The graph option doesn't apply: a SPARQL rule's query
 * determines the graphs it reads from.
 */
export function generateSparqlRuleQueries(
  shapes: DatasetCore,
  options: SparqlGenerationOptions,
) {
  const sparqlGenerator = new SparqlGenerator(shapes);
  return sparqlGenerator.getSparqlRuleQueries(options);
}

/*
 * Checks that the data of each named shape can be retrieved completely: none
 * is nested deeper than MAX_SHAPE_DEPTH or refers back to itself. A shape
 * whose data is only partly retrieved would be validated on part of the data,
 * so this is checked when the shapes are loaded. Every IRI subject is checked,
 * since a rule can link to a validation shape without a type; the blank node
 * shapes are checked through the named shapes that refer to them. The
 * description names the shapes in the error, e.g. "Rules".
 */
export function checkShapeNesting(shapes: DatasetCore, description: string) {
  const namedShapes = rdf.termSet();
  const quads = shapes.match();
  for (const { subject } of quads) {
    if (subject.termType === TermType.NamedNode) namedShapes.add(subject);
  }
  const failures = [];
  const sparqlGenerator = new SparqlGenerator(shapes);
  const focus = sparqlGenerator.createVariable("focus");
  for (const shape of namedShapes) {
    try {
      sparqlGenerator.getShapeBranches(shape, focus, []);
    } catch (error) {
      failures.push(`${shape.value}: ${(error as Error).message}`);
    }
  }
  if (failures.length) {
    throw new Error(
      `${description} can't be retrieved completely: ${failures.join(", ")}`,
    );
  }
}

/*
 * Generates a SELECT query for the focus nodes the targets of a shape select,
 * bound to ?focusNode: at most limit of them, ordered by focus node, so
 * offset selects the next ones. Only IRIs are selected: a target can select
 * literals and blank nodes, which aren't resources to validate, and filtering
 * them out before LIMIT keeps a page full when more focus nodes follow. A shape without a target selects the
 * given focus nodes, or else every resource, i.e. every node with a type.
 */
export function generateFocusNodeQuery(
  shapes,
  shape: string | Term,
  options: FocusNodeQueryOptions,
) {
  const { limit, offset = 0 } = options;

  const sparqlGenerator = new SparqlGenerator(shapes);
  const shapeTerm = toTerm(shape);
  const branches = sparqlGenerator.getFocusNodeBranches(shapeTerm, options);

  return `${sparqlGenerator.getPrologue(shapeTerm)}SELECT DISTINCT ?focusNode WHERE {
${renderUnion(renderDistinctBranches(branches), options.graph)}
  FILTER(isIRI(?focusNode))
}
ORDER BY ?focusNode
LIMIT ${limit}${offset ? `\nOFFSET ${offset}` : ""}`;
}
