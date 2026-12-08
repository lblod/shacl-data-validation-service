import type { Term } from "@rdfjs/types";
import rdf from "rdf-ext";
import {
  checkReferencedShapes,
  insertContentInDataset,
  shapeWithReferencedShapes,
} from "../util/rdf-ext-helpers";
import { listFiles, readFile } from "../util/config";
import { getShapeData } from "./resource-retrieval";
import { checkShapeNesting } from "./sparql-generation";

const VALIDATION_SHAPES_FOLDER = "config/validation-shapes/";

// Only used through the functions of this module, set by initValidationShapes
let VALIDATION_SHAPES = rdf.dataset();

// The validation shapes in the turtle files of the folder, checked
async function loadValidationShapes(folder: string) {
  const shapes = rdf.dataset();
  const shapeFiles = await listFiles(folder);
  for (const filePath of shapeFiles) {
    const fileContents = await readFile(filePath);
    await insertContentInDataset(fileContents, shapes);
  }
  checkReferencedShapes(shapes, "Validation shapes");
  checkShapeNesting(shapes, "Validation shapes");
  return shapes;
}

// Loads the validation shapes the functions of this module use. Returns them,
// e.g. for tests that generate queries from them.
export async function initValidationShapes(folder = VALIDATION_SHAPES_FOLDER) {
  VALIDATION_SHAPES = await loadValidationShapes(folder);
  return VALIDATION_SHAPES;
}

// Whether a validation shape is loaded
export function hasValidationShape(shape: Term) {
  return VALIDATION_SHAPES.match(shape).size > 0;
}

// The data of a resource needed to validate it against a validation shape
export function getValidationShapeData(shape: Term, uri: string) {
  return getShapeData(shape, uri, VALIDATION_SHAPES);
}

// A validation shape with the shapes it refers to
export function getValidationShape(shape: Term) {
  return shapeWithReferencedShapes(shape, VALIDATION_SHAPES);
}
