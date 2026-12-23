import envvar from "env-var";
import { sparqlEscapeUri } from "mu";
import rdf from "rdf-ext";
import { updateWithSleep } from "./query";

const INSERT_BATCH_SIZE = envvar
  .get("INSERT_BATCH_SIZE")
  .default("100")
  .asIntPositive();

export async function insertDataset(dataset, graph) {
  const batches = datasetToBatches(dataset);

  for (const batch of batches) {
    const insertQuery = `INSERT DATA {
        GRAPH ${sparqlEscapeUri(graph)} {
          ${batch.toString()}
        }
      }`;

    try {
      await updateWithSleep(insertQuery);
    } catch (e) {
      throw new Error(
        `${e.message}\n\nQuery that caused error:\n${insertQuery}`,
        {
          cause: e,
        },
      );
    }
  }
}

function datasetToBatches(dataset) {
  const quads = Array.from(dataset);

  const batches = [];
  for (let i = 0; i < quads.length; i += INSERT_BATCH_SIZE) {
    const batch = rdf.dataset(quads.slice(i, i + INSERT_BATCH_SIZE));
    batches.push(batch);
  }

  return batches;
}
