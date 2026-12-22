import { fstatSync, writeFileSync } from "node:fs";
import { readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TextDecoder } from "node:util";

import type { Counts, InputUsage } from "./dictionary.js";
export { parseFile } from "./parser.js";

export interface FilesOutput {
  input: Record<string, InputUsage>;
  translations: Record<string, Counts>;
}

export async function getTranslationFiles(
  i18nFolderPath: string,
  fileTypes: string[] = ["json"],
): Promise<string[]> {
  return readMatchingFiles(i18nFolderPath, fileTypes);
}

export async function getProjectFiles(
  projectPath: string,
  fileTypes: string[] = ["ts", "html"],
): Promise<string[]> {
  return readMatchingFiles(projectPath, fileTypes);
}

async function readMatchingFiles(inputPath: string, fileTypes: string[]): Promise<string[]> {
  const suffixes = fileTypes
    .map((type) => type.trim().replace(/^\./, "").toLowerCase())
    .filter(Boolean)
    .map((type) => "." + type);
  if (!suffixes.length) {
    throw new Error("Specify at least one file extension for " + inputPath);
  }

  // Only track the current path so distinct aliases of a directory are retained.
  const ancestors = new Set<string>();
  const matchingFiles: string[] = [];

  async function visit(directory: string, canonicalPath: string): Promise<void> {
    if (ancestors.has(canonicalPath)) return;
    ancestors.add(canonicalPath);

    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;

      const entryPath = join(directory, entry.name);
      let target: Pick<typeof entry, "isFile" | "isDirectory"> = entry;
      if (entry.isSymbolicLink()) {
        try {
          target = await stat(entryPath);
        } catch (error) {
          // A dangling link or a link loop is not a source file.
          if (error instanceof Error && "code" in error &&
              (error.code === "ENOENT" || error.code === "ELOOP" || error.code === "ENOTDIR")) {
            continue;
          }
          throw error;
        }
      }

      if (target.isDirectory()) {
        const resolved = entry.isSymbolicLink() ? await realpath(entryPath) : join(canonicalPath, entry.name);
        await visit(entryPath, resolved);
      } else if (target.isFile()) {
        const name = entry.name.toLowerCase();
        if (suffixes.some((suffix) => name.endsWith(suffix))) matchingFiles.push(entryPath);
      }
    }

    ancestors.delete(canonicalPath);
  }

  await visit(inputPath, await realpath(inputPath));
  return matchingFiles.sort();
}

// Decode the optional UTF-8 BOM and reject invalid bytes instead of silently
// changing translation keys to include replacement characters.
const utf8 = new TextDecoder("utf-8", { fatal: true });

async function readJson(fileName: string, kind: "translation file" | "report"): Promise<unknown> {
  const contents = await readFile(fileName);
  try {
    return JSON.parse(utf8.decode(contents));
  } catch (error) {
    throw new Error("Invalid JSON in " + kind + ": " + fileName, { cause: error });
  }
}

export async function parseTranslation(fileName: string): Promise<Record<string, unknown>> {
  const parsed = await readJson(fileName, "translation file");
  if (!isRecord(parsed)) {
    throw new Error("Translation file must contain a JSON object: " + fileName);
  }

  return flattenObject(parsed);
}

function flattenObject(
  object: Record<string, unknown>,
  parent = "",
  result: Record<string, unknown> = Object.create(null) as Record<string, unknown>,
): Record<string, unknown> {
  for (const [key, value] of Object.entries(object)) {
    const propertyName = parent ? parent + "." + key : key;
    flattenValue(value, propertyName, result);
  }

  return result;
}

function flattenValue(
  value: unknown,
  propertyName: string,
  result: Record<string, unknown>,
): void {
  if (value === null) return;
  if (isRecord(value)) {
    flattenObject(value, propertyName, result);
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => flattenValue(item, propertyName + "." + index, result));
    return;
  }

  result[propertyName] = value;
}

export async function writeJsonOrStdout(jsonPath: string | undefined, data: unknown): Promise<void> {
  const serialized = JSON.stringify(data, null, 2);
  if (serialized === undefined) {
    throw new Error("The command produced a value that cannot be serialized as JSON.");
  }

  const output = serialized + "\n";
  if (!jsonPath) {
    // The stdout stream can treat a short write to a regular file as complete.
    // writeFileSync retries the remainder. Pipes need Node's stream buffering.
    if (fstatSync(process.stdout.fd).isFile()) {
      writeFileSync(process.stdout.fd, output);
    } else {
      process.stdout.write(output);
    }
    return;
  }

  const outputPath = jsonPath.endsWith(".json") ? jsonPath : jsonPath + ".json";
  await writeFile(outputPath, output, "utf8");
  console.error('Results were written to "' + outputPath + '" file.');
}

export async function readFilesOutput(fileName: string): Promise<FilesOutput> {
  const parsed = await readJson(fileName, "report");
  assertFilesOutput(parsed, fileName);
  return parsed;
}

function assertFilesOutput(parsed: unknown, fileName: string): asserts parsed is FilesOutput {
  if (!isRecord(parsed) || !isRecord(parsed.input) || !isRecord(parsed.translations)) {
    throw new Error("Report must contain input and translations objects: " + fileName);
  }

  for (const [key, usage] of Object.entries(parsed.input)) {
    if (!isRecord(usage) || !isCount(usage.amount) || !Array.isArray(usage.files) ||
        !usage.files.every((path) => typeof path === "string")) {
      throw new Error("Invalid input usage for " + key + " in report: " + fileName);
    }
  }
  for (const [language, counts] of Object.entries(parsed.translations)) {
    if (!isRecord(counts) || !Object.values(counts).every(isCount)) {
      throw new Error("Invalid translation counts for " + language + " in report: " + fileName);
    }
  }
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
