# SHACL data validation service

> [!Warning]
> This service is currently under construction.  Its API and data model are subject to change.

The SHACL data validation service provides functionality to validate data resources against [SHACL](https://www.w3.org/TR/shacl/) node shapes.  It can be configured with rules, also defined as SHACL node shapes, that specify to which resources they apply and which SHACL node shapes should be used to validate such resources.  This service uses the [shacl-engine](https://github.com/rdf-ext/shacl-engine) to perform the actual validations.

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
This services expects two kinds of configuration: 1) a set of rules describing which validations should be applied to certain resources; and 2) a set of SHACL node shapes used in the actual data validation.  The following subsection describes each of these.

The code snippets in the following sections assume the following prefixes to be defined.

```ttl
@prefix ext: <http://mu.semte.ch/vocabularies/ext/> .
@prefix org: <http://www.w3.org/ns/org#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
@prefix regorg: <http://www.w3.org/ns/regorg#> .
```

### Rules
The rules should be specified in turtle files in the `config/rules` folder.  The service will read and parse each all turtle files in that folder on startup.  Each rule is a SHACL node shape that describes at least the resource type it applies to and the validation shapes that should be used to validate such resources.  For example, the following snippet specifies that all resources of type `org:Organization` should be validated against the `ext:organizationShape` node shape.  Note, the latter should be configured as described in [validation shapes section](#validation-shapes).

```ttl
ext:organizationRule a sh:NodeShape ;
  sh:targetClass org:Organization ;
  ext:validationShape ext:organizationShape .
```

A rule can specify property shapes to further refine to which instance of a resource type it applies.  For example, the following rules applies only to `org:Organization` resources that have the correct value for `regorg:orgStatus`.

```ttl
ext:activeOrganizationRule a sh:NodeShape ;
  sh:targetClass org:Organization ;
  sh:property [
    sh:path regorg:orgStatus ;
    sh:hasValue <http://lblod.data.gift/concepts/63cc561de9188d64ba5840a42ae8f0d6> ;
    ] ;
  ext:validationShape ext:organizationWithAltNameShape .
```

### Validation shapes
The SHACL node shapes used to actually validate data resources should be specified in turtle files in the `config/validation-shapes` folder.  The service will read and parse all turtle files in that folder on startup.

For more information on defining SHACL node shapes see the [SHACL](https://www.w3.org/TR/shacl/) recommendation or the example files in the configuration folder.

TODO: For shapes with explicit URIs, it is the user's responsibility to update the URI when shapes change (and ensure this shape has a mu:uuid triple.)

### Environment variables.

|Name                |Description                                                                                                                        |Default value                                      |
|--------------------|-----------------------------------------------------------------------------------------------------------------------------------|---------------------------------------------------|
|REPORT_GRAPH        |The graph to which validation reports are written, every produced validation report will be inserted into this graph.              |http://mu.semte.ch/graphs/shacl-validation-reports |
|REPORT_RESOURCE_BASE|The base URI used for resources in the validation reports.                                                                         |http://data.lblod.info/id/shacl-validation-reports/|
|MAX_REPORTS         |The number of report files to keep.  The oldest report files are removed.                                                          |100                                                |
|REPORT_FORMAT       |The format of the report files: "n-triples" or "json-ld"                                                                           |n-triples                                          |
|REPORT_DEBUG_RESULTS|Whether reports also hold a result for each passed validation, with severity `shn:Debug`.  Resources that conform get a report too.|false                                              |
|LOGLEVEL            |Level of logging to the console: "silent" or "info"                                                                                |silent                                             |
|QUEUE_POLL_INTERVAL |The number of milliseconds to wait before rechecking the queue.                                                                    |100                                                |
|ENABLE_TEST_API     |Whether to enable the endpoints under `/test`, these should only be used for testing and debugging during development              |false                                              |
|BATCH_SIZE          |The maximum number of triples written into the store in a single `INSERT` query                                                    |100                                                |
|SLEEP_TIME          |The time (in milliseconds) to wait between insert queries                                                                          |1000                                               |

> [!NOTE]
> The `MAX_REPORTS` environment variable only affects the amount of report files kept, not the number of reports kept in the `REPORT_GRAPH`.   If you want to periodically remove old or outdated reports from the triplestore consider using the [db-cleanup-service](https://github.com/lblod/db-cleanup-service).

## Methodology
### Resource retrieval
Currently, retrieving the appropriate triples for a given resource (type) consists of hardcoded queries.  In the future this will be made more dynamic, for example by automatically querying the appropriate data based on the information in the rules and validation shapes.

At the time of writing only queries for `org:Organization` and `person:Person` resources are provided.  Furthermore, these queries are incomplete with respect to the full range of properties for such resources.

### Resource validation
This services determines against which SHACL node shapes a resource should be validated in two steps.  First, the applicable rules are determined for the resource at hand.  An initial selection of rules is done by selecting all those rules whose `sh:targetClass` specifies a resource type that corresponds to a type of the resource at hand.  This set of rules is then filtered to those rules to which the resource conforms.  For this, a `shacl-engine/Validator` is used to `validate` the resource against each individual rule.  Only rules for which the resulting validation report states the resource conforms are considered to be applicable to the resource at hand.

Second, the validation shapes linked by the applicable rules are collected.  The resource is validated against all of these shapes using a `shacl-engine/Validator` that receives as input these shapes as well as the resource at hand.  The validation report is return as is, currently without any further processing.

When a resource isn't valid, its report is written as N-Triples to `/share/<timestamp>--report.nt`.  A report of a validation against a single shape is named after that shape instead: `<timestamp>--report-<local name>.nt`.  Only the newest `MAX_REPORTS` reports are kept.

With `REPORT_FORMAT` set to `json-ld`, the reports are written as JSON-LD instead, with the extension `.jsonld`.  Each report embeds the context in [config/contexts/validation-report.jsonld](config/contexts/validation-report.jsonld), which names the SHACL terms by their local name, e.g. `result`, `focusNode` and `resultMessage`, with the messages by language.  The report is canonicalised first, so the same report gives the same file.

With `REPORT_DEBUG_RESULTS` set, the report also has a result for each passed validation, with severity `shn:Debug` (`https://schemas.link/shacl-next#Debug`), which doesn't affect `sh:conforms`.  A report is then written for each validated resource, also when it conforms.

## API
### GET /health
Returns `{ "status": "ok" }` if the service is running.

#### Test API
The following endpoints are only available when `ENABLE_TEST_API` is set to true.

### GET /test/validate/:uri
Endpoint meant for testing during service development.  The service will try to retrieve the data for the resource with the given URI and try to validate it according to the service's configuration.
