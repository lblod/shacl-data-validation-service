# SHACL data validation service

> [!Warning]
> This service is currently under construction.  Its API and data model are subject to change.

The SHACL data validation service provides functionality to validate data resources against [SHACL](https://www.w3.org/TR/shacl/) node shapes.  Rules, which are SHACL node shapes themselves, decide which resources are validated against which shapes.  This service uses the [shacl-engine](https://github.com/rdf-ext/shacl-engine) to perform the actual validations.

## Getting started
### How to add the service to your application
Add the service tho your application's `docker-compose.yml`.  The `/config` volume is where the configuration files will be loaded from, see the [configuration](#configuration) for more info.  The `/share` volume is the service will write its report files.

```yaml
  shacl-data-validation:
    image: lblod/shacl-data-validation-service:x.y.z
    volumes:
      - ./config/shacl-data-validation:/config
      - ./data/shacl-validation:/share
```

Second, configure your application's [delta notifier](https://github.com/mu-semtech/delta-notifier) to forward the appropriate delta messages to this service.  The simplest configuration is to forward all delta messages to the service.  It is advised to enable the `ignoreFromSelf` option to avoid that this service will react to its own validation report insertions.

```js
// delta notifier configuration
export default [
  {
    match: {
      subject: {},
    },
    callback: {
      url: "http://shacl-data-validation/delta",
      method: "POST",
    },
    options: {
      resourceFormat: "v0.0.1",  // Make sure to use this format, v0.0.0-genesis is NOT suported
      gracePeriod: 10000,
      ignoreFromSelf: true,  // Not strictly necessary but decreases the load on the service
    },
  },
];
```

Consult the delta notifier documentation if you want to limit which delta messages are forwarded to the service.  Be aware that is may interact with the service's configuration in unexpected ways.

## Configuration
This service is configured with a set of rules and a set of SHACL node shapes used in the actual data validation.

The code snippets in the following sections assume the following prefixes to be defined.

```ttl
@prefix ext: <http://mu.semte.ch/vocabularies/ext/> .
@prefix org: <http://www.w3.org/ns/org#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix skos: <http://www.w3.org/2004/02/skos/core#> .
@prefix regorg: <http://www.w3.org/ns/regorg#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .
```

### Rules
The rules should be specified in turtle files in the `config/rules` folder.  The service will read and parse all turtle files in that folder on startup.  A rule is a SHACL node shape that links to the validation shapes to validate resources against with `ext:validationShape`.  A rule applies to a resource when its targets select the resource and the resource conforms to the rule, e.g. to its property shapes.  For example, the following rule validates every `org:Organization` against `ext:organizationShape`:

```ttl
ext:organizationRule a sh:NodeShape ;
  sh:targetClass org:Organization ;
  ext:validationShape ext:organizationShape .
```

The targets can be `sh:targetClass`, `sh:targetNode`, `sh:targetSubjectsOf`, `sh:targetObjectsOf` or a [SPARQL-based target](https://www.w3.org/TR/shacl-af/#SPARQLTarget).  The constraints of a rule further refine to which resources it applies.  For example, the following rule applies only to `org:Organization` resources that have the correct value for `regorg:orgStatus`.  Other organizations are not validated against `ext:organizationWithAltNameShape`, so it doesn't report a violation for them.

```ttl
ext:activeOrganizationRule a sh:NodeShape ;
  sh:targetClass org:Organization ;
  sh:property [
    sh:path regorg:orgStatus ;
    sh:hasValue <http://lblod.data.gift/concepts/63cc561de9188d64ba5840a42ae8f0d6> ;
  ] ;
  ext:validationShape ext:organizationWithAltNameShape .
```

#### SPARQL-based targets
A rule can select resources with its own query, in the `sh:select` of a SPARQL-based target:

```ttl
ext:prefixes sh:declare [
  sh:prefix "besluit" ;
  sh:namespace "http://data.vlaanderen.be/ns/besluit#"^^xsd:anyURI
] .

ext:sessionRule a sh:NodeShape ;
  sh:target [
    a sh:SPARQLTarget ;
    sh:prefixes ext:prefixes ;
    sh:select """
      SELECT ?this WHERE {
        ?this a besluit:Zitting ;
          besluit:isGehoudenDoor ?bestuursorgaan .
      }"""
  ] ;
  ext:validationShape ext:sessionShape .
```

The service inserts this query as text in a larger query, so it has to follow these rules:

1. It starts with `SELECT ?this WHERE {` or `SELECT DISTINCT ?this WHERE {`, after any `PREFIX` declarations.  `$this` is allowed too.  There are no comments before `WHERE {`.
2. Its prefixes, declared with `sh:prefixes` or `PREFIX`, don't clash: within a rule, a prefix always has the same namespace.
3. It uses `[]` instead of a blank node label like `_:x`.
4. A subquery directly after `WHERE {` has its own braces: `WHERE { { SELECT ... } }`.
5. It has no strings that span several lines.

Other variables can have any name.  The query can have its own `LIMIT`, `ORDER BY` or `VALUES`.

This service doesn't check these rules.  A query that breaks them can give an error when it runs, be slow or select the wrong resources.

#### Linked validation shapes
A rule can link to several validation shapes using `ext:validationShape`. Vice versa, a validation shape can be used by multiple rules.
This service doesn't start when a rule links to a validation shape that isn't configured.

### Validation shapes
The SHACL node shapes used to actually validate data resources should be configured in turtle files in the `config/validation-shapes` folder.  The service will read and parse all turtle files in that folder on startup.

The rules decide which resources a validation shape validates, so a validation shape doesn't need a target.  A target of a validation shape has no effect: it doesn't select resources to validate, and it doesn't restrict the data retrieved to validate a resource.

Node shapes *can* share a property shape by referring to its URI. A property shape is validated for each node shape that refers to it with `sh:property`. For example, organizations are expected to have at least one prefLabel:

```ttl
ext:organizationShape a sh:NodeShape ;
  sh:property ext:hasLabel .

ext:hasLabel a sh:PropertyShape ;
  sh:path skos:prefLabel ;
  sh:minCount 1 .
```

> [!IMPORTANT]
> For property shapes with an explicit URI it is advised to use a stable URI and update it accordingly when the shapes changes.  Note that property shapes can be stored in the triplestore as part of validation reports.

For more information on defining SHACL node shapes see the [SHACL](https://www.w3.org/TR/shacl/) recommendation or the example files in the configuration folder.

### SPARQL rules
A rule or a validation shape can add triples to the data of a resource before the resource is checked against it, with [SPARQL rules](https://www.w3.org/TR/shacl-af/#SPARQLRule).  This works around data that would otherwise fail a validation, for example an organization with an `rdfs:label` but no `skos:prefLabel`.  The following SPARQL rule, added to `ext:organizationShape` from above, constructs a Dutch `skos:prefLabel` from the `rdfs:label`, so the organization passes `ext:hasLabel`.

```ttl
ext:organizationShape a sh:NodeShape ;
  sh:property ext:hasLabel ;
  sh:rule [
    a sh:SPARQLRule ;
    sh:construct """
      PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
      PREFIX skos: <http://www.w3.org/2004/02/skos/core#>
      CONSTRUCT { $this skos:prefLabel ?prefLabel . }
      WHERE {
        $this rdfs:label ?label .
        FILTER NOT EXISTS { $this skos:prefLabel ?existing . }
        BIND(STRLANG(STR(?label), "nl") AS ?prefLabel)
      }"""
  ] .
```

The service runs the `sh:construct` query of each `sh:rule` of the rule or validation shape on the store, with `$this` (or `?this`) replaced by the IRI of the resource, and adds the triples it constructs to the data the resource is checked against that shape on.  Only the SPARQL rules of that shape run.  For a rule, the constructed triples count towards whether the rule applies, but the rule's targets select resources on the store's data, without them.

When writing a SPARQL rule:
- The replacement of `$this` and `?this` is done as text, everywhere in the query.  So use them only where an IRI can stand.  They can be used in the `CONSTRUCT` template, in the patterns of `WHERE`, and in `FILTER` and `BIND` expressions such as `STR($this)`.  They can't be used in the `SELECT` list of a subquery, after `AS`, in `VALUES` or in `GROUP BY`.  Other variables can have any name: each SPARQL rule runs as a separate query.
- Declare prefixes with `PREFIX` in the query, or with `sh:prefixes` on the `sh:rule` node, like a SPARQL-based target.  Within one SPARQL rule a prefix must have one namespace.  Different SPARQL rules, and the targets, don't have to agree on their prefixes.
- The query runs through sudo on all graphs, unless it uses `GRAPH` itself.  The triples it constructs are only added to the data of the validation, not to the store.
- Each SPARQL rule runs on the store's data: it doesn't see the triples other SPARQL rules construct.
- The data of a node that is only linked through a constructed triple is not retrieved.
- Not supported: `sh:condition`, `sh:order`, `sh:deactivated` and triple rules (`sh:TripleRule`).  A shape with a `sh:condition` gives an error when a resource is validated against it; the others aren't checked yet, so don't use them.

### Message variables
A `sh:message` can contain variables, which the service fills in:
- `{$value}`: the value that failed the validation;
- `{$name}`: the values of a property of that value.  List the property with `ext:messagePath` on the same shape as the message.  The name of the variable is the last part of the property IRI, following the last `/` or `#`: `ex:oldStreet` gives `{$oldStreet}`.

You can also write `{?name}` instead of `{$name}`.

For example:

```ttl
@prefix ex: <http://example.org/> .

ext:addressShape a sh:NodeShape ;
  sh:property [
    sh:path ex:address ;
    sh:node ext:withoutOldStreet ;
    sh:message "Address {$value} still has the old street {$oldStreet}"@en ;
    ext:messagePath ex:oldStreet
  ] .

ext:withoutOldStreet a sh:NodeShape ;
  sh:property [
    sh:path ex:oldStreet ;
    sh:maxCount 0
  ] .
```

When a resource has address `ex:address1`, and that address still has an `ex:oldStreet`:
- `{$value}` → `ex:address1`;
- `{$oldStreet}` → the `ex:oldStreet` values of `ex:address1` in the data.

Good to know:
- Several values are sorted and separated by `, `.
- Only the data of the shape is used: the triples along its paths, and the triples its [SPARQL rules](#sparql-rules) construct.  So the property must be on a path of the shape, like `ex:oldStreet` in `ext:withoutOldStreet`, or be constructed by a SPARQL rule.  Otherwise the variable is empty.
- A variable the service doesn't know, e.g. a typo, stays in the message as it is.
- The SHACL engine itself fills the parameters of the constraint, e.g. `{$minCount}`.

### Environment variables.

|Name                |Description                                                                                                                        |Default value                                      |
|--------------------|-----------------------------------------------------------------------------------------------------------------------------------|---------------------------------------------------|
|REPORT_GRAPH        |The graph to which validation reports are written, every produced validation report will be inserted into this graph.              |http://mu.semte.ch/graphs/shacl-validation-reports |
|REPORT_RESOURCE_BASE|The base URI used for resources in the validation reports.                                                                         |http://data.lblod.info/id/shacl-validation-reports/|
|ENABLE_TEST_API     |Whether to enable the endpoints under `/test`, these should only be used for testing and debugging during development              |false                                              |
|LOGLEVEL            |Level of logging to the console: "silent" or "info"                                                                                |silent                                             |
|MAX_REPORTS         |The number of reports to keep.  The oldest reports are removed.                                                                    |100                                                |
|MAX_SHAPE_DEPTH     |How many levels deep shapes can be nested.  The service doesn't start when a shape is nested deeper.                               |10                                                 |
|QUEUE_POLL_INTERVAL |The number of milliseconds to wait before rechecking the queue.                                                                    |100                                                |
|REPORT_DEBUG_RESULTS|Whether reports also hold a result for each passed validation, with severity `shn:Debug`.  Resources that conform get a report too.|false                                              |
|VALIDATE_ONLY_ONCE  |Whether a resource is validated against a validation shape only once, see below.                                                   |true                                               |
|REPORT_FORMAT       |The format of the report files: "n-triples" or "json-ld"                                                                           |n-triples                                          |
|INSERT_BATCH_SIZE   |The maximum number of triples written into the store in a single `INSERT` query                                                    |100                                                |
|SLEEP_BETWEEN_QUERIES|The minimum number of milliseconds between the end of a query on the triplestore and the start of the next one                    |1000                                               |
|CRON_PATTERN        |The cron expression of the periodic validation of the resources the rules target, e.g. `0 2 * * *`; unset, there is none           |                                                   |
|DISABLE_INITIAL_VALIDATION|Whether to skip the validation of every resource the rules target when the service starts                                          |true                                               |
|TARGET_BATCH_SIZE   |The number of resources a rule selects at a time for the full validation                                                           |100                                                |

> [!NOTE]
> The `MAX_REPORTS` environment variable only affects the amount of report files kept, not the number of reports kept in the `REPORT_GRAPH`.   If you want to periodically remove old or outdated reports from the triplestore consider using the [db-cleanup-service](https://github.com/lblod/db-cleanup-service).

With `VALIDATE_ONLY_ONCE` set, which is the default, a resource is validated against a validation shape only once.  Each report in the `REPORT_GRAPH` links to the validated resource with `dcterms:subject` and to its validation shape with `ext:validationShape`.  When such a report exists, the shape is skipped for that resource, also for delta messages.  Whether a shape is skipped depends only on the URIs of the resource and of the validation shape, not on the rules: giving a rule a new URI doesn't validate a resource again.  To validate a resource again after a validation shape changes, give the shape a new URI and link the rules to it, or remove the report from the `REPORT_GRAPH`.  Reports without the `ext:validationShape` link are not taken into account.  Without `VALIDATE_ONLY_ONCE`, every validation validates the resource again and adds a new report.

## Methodology
A resource is handled in two phases: first, the rules are selected that target the resource (using a combination of a generated SELECT query and validation), and second, the resource gets validated with the validation shapes that are linked with the selected rules. Both phases retrieve the data of the resource with the same generated CONSTRUCT queries and validate it with the same validator.

The data of a resource is retrieved with a CONSTRUCT query that `generateConstructQuery` generates from a rule or a validation shape: the triples along its property paths and the data of the shapes it refers to, such as `sh:node` and `sh:or`.  The query always retrieves the data of a single resource: its focus node variable is bound to the resource with `VALUES`.

The query can only retrieve the data of a shape completely when its nesting is bounded.  This service doesn't start when a rule or validation shape nests shapes deeper than `MAX_SHAPE_DEPTH` levels, or refers back to itself, directly or through the shapes it refers to (a recursive shape, e.g. `sh:node` back to itself along a property path).  For such a shape, the query would miss some of the data, so the validation could give wrong results.  The depth is limited because the query can grow very fast: if every shape links to three others, each further link adds three times as many parts to the query.  Each nested shape (also a property shape) counts as a level.  A `sh:class` constraint on a value of the shape's own class, e.g. an agendapunt that refers to the previous agendapunt, isn't recursive: it only checks the type of the value.

The queries run through sudo, bypassing the authorization of mu-authorization, and don't specify a `GRAPH`, so they read the data from all graphs.

SPARQL-based constraints (`sh:sparql`) and SPARQL-based targets without a `sh:select` are not supported.

`sh:deactivated` is not supported: to stop using a rule, remove it or comment it out. A deactivated rule conforms, so it would apply to every resource its targets select.

### Rule selection
A rule applies to a resource when its targets select the resource and the resource conforms to the rule.  `generateFocusNodeQuery` (see [lib/sparql-generation.ts](lib/sparql-generation.ts)) generates a SELECT query from the [target declarations](https://www.w3.org/TR/shacl/#targets) of a rule.  Each target becomes a graph pattern binding `?focusNode`, and the patterns of the targets are the branches of a `UNION`. A rule without targets selects every resource with a type.  The query only selects IRIs: the literals and blank nodes a target selects aren't resources to validate.

For the resource being handled, the query is restricted to that resource with a `LIMIT` of 1, for each rule.  For the full validation, the query selects `TARGET_BATCH_SIZE` resources of a rule at a time, ordered by resource, so an `OFFSET` selects the next ones (see [When a resource is validated](#when-a-resource-is-validated)).

If the query selects the resource, the data needed for the property shapes of the rule is retrieved, as described above, and validated. If the resource conforms, the rule applies to the resource.

### Resource validation
A resource is validated against each validation shape separately. The data of the resource is retrieved using a CONSTRUCT query as described above. The SHACL engine does not resolve the target of the shape, and only validates the resource. The data can hold other resources, for example a value node of the same class, without the data needed to validate them.  When no data is retrieved for a resource, it is validated on a placeholder triple that no shape refers to instead.

When a resource doesn't conform to a validation shape, the report of that shape is written as N-Triples to `/share/<timestamp>--report-<local name>.nt`, named after the shape.  Only the newest `MAX_REPORTS` reports are kept.

With `REPORT_FORMAT` set to `json-ld`, the reports are written as JSON-LD instead, with the extension `.jsonld`.  Each report embeds the context in [config/contexts/validation-report.jsonld](config/contexts/validation-report.jsonld), which names the SHACL terms by their local name, e.g. `result`, `focusNode` and `resultMessage`, with the messages by language.  The report is canonicalised first, so the same report gives the same file.

With `REPORT_DEBUG_RESULTS` set, the report also has a result for each passed validation, with severity `shn:Debug` (`https://schemas.link/shacl-next#Debug`), which doesn't affect `sh:conforms`.  A report is then written for each validation shape a resource is validated against, also when it conforms.

### When a resource is validated
When a delta message mentions a resource, the service checks which rules apply for the resource and validates it against their validation shapes.  A full validation validates every resource the rules target.  A run starts:
- periodically, with `CRON_PATTERN` set;
- once when the service starts, with `DISABLE_INITIAL_VALIDATION` set to false;
- on request, with `GET /test/validate-all`.

A run first selects the resources in batches of `TARGET_BATCH_SIZE`: for each rule, its focus node query selects a batch, and an `OFFSET` selects the next one, until a batch is shorter.  Then the selected resources are validated, one after the other, separately from the queue of the delta messages.  A resource that is targeted by several rules is validated once per run.  Only one run is busy at a time: a run that starts while another one is busy is skipped.  `SLEEP_BETWEEN_QUERIES` gives the triplestore a rest between queries, the inserts of the reports included: a query starts at least that many milliseconds after the previous one ended.  A run doesn't know which resources were validated before, so each run validates all of them.

## Tests
The tests check which resources the targets of a shape select, which rules apply to a resource, the text of the generated CONSTRUCT queries and the validation per shape, without a triplestore.  Run them with `npm test`.

## API
### GET /health
Returns `{ "status": "ok" }` if the service is running.

#### Test API
The following endpoints are only available when `ENABLE_TEST_API` is set to true.

### GET /test/validate/:uri
Endpoint meant for testing during service development.  The service will determine the rules that apply to the resource with the given URI, and validate it against the validation shapes they link to.

### GET /test/validate-all
Starts a run of the full validation (see [When a resource is validated](#when-a-resource-is-validated)): every resource the rules target is validated.  Returns at once, with status 409 when a run is already busy.
