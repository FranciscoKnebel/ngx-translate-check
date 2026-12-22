import { join } from "node:path";

import type { Command } from "commander";

import { addInputString, type Counts, type InputUsage } from "../utils/dictionary.js";
import {
  getProjectFiles,
  getTranslationFiles,
  parseFile,
  parseTranslation,
  writeJsonOrStdout,
  type FilesOutput,
} from "../utils/files.js";

interface FilesCommandOptions {
  i18n: string;
  i18nPath?: string;
  i18nTypes: string;
  inputTypes: string;
  json?: string;
  translateService: string;
}

export function registerFilesCommand(program: Command): void {
  program
    .command("files <path>")
    .option("--i18n <folder>", "i18n translation files folder inside project.", "src/assets/i18n")
    .option("--i18nPath <path>", "Path to translation folder if files are outside project.")
    .option("--i18nTypes <types>", "Comma-separated file types for i18n files.", "json")
    .option("--inputTypes <types>", "Comma-separated file types for project files.", "ts,html,js")
    .option(
      "--translateService <name>",
      "Name of the ngx-translate service variable in project files.",
      "translateService",
    )
    .option("--json <path>", "Save output to <path> file.")
    .description(
      "Parses project files and i18n files to find usage of i18n strings.",
    )
    .action(async (projectPath: string, options: FilesCommandOptions) => {
      const i18nPath = options.i18nPath ?? join(projectPath, options.i18n);
      const projectFileTypes = splitTypes(options.inputTypes);
      const translationFileTypes = splitTypes(options.i18nTypes);

      const [projectFiles, translationFiles] = await Promise.all([
        getProjectFiles(projectPath, projectFileTypes),
        getTranslationFiles(i18nPath, translationFileTypes),
      ]);

      const input = new Map<string, InputUsage>();
      for (const file of projectFiles) {
        for (const key of parseFile(file, options.translateService)) {
          addInputString(input, key, file);
        }
      }

      const translations: FilesOutput["translations"] = Object.create(null);
      for (const file of translationFiles) {
        const counts: Counts = Object.create(null);
        for (const key of Object.keys(await parseTranslation(file))) {
          counts[key] = 1;
        }
        translations[file] = counts;
      }

      console.error(
        "Scanned " + projectFiles.length + " project files and " +
        translationFiles.length + " translation files. Found " + input.size + " unique keys.",
      );
      const response: FilesOutput = { input: Object.fromEntries(input), translations };
      await writeJsonOrStdout(options.json, response);
    });
}

function splitTypes(types: string): string[] {
  return types
    .split(",")
    .map((type) => type.trim())
    .filter(Boolean);
}
