import type { Command } from "commander";

import { indexCounts, onlyIn, type Counts } from "../utils/dictionary.js";
import { readFilesOutput, writeJsonOrStdout } from "../utils/files.js";

export function registerDiffInputCommand(program: Command): void {
  program
    .command("diff-input <path>")
    .option("--json <path>", "Save output to <path> file.")
    .description("Compare project usage with each translation file in a files report.")
    .action(async (fileName: string, options: { json?: string }) => {
      const report = await readFilesOutput(fileName);
      const counts: Counts = Object.create(null);
      for (const [key, usage] of Object.entries(report.input)) {
        counts[key] = usage.amount;
      }
      const input = indexCounts(counts);
      const response: Record<string, Record<string, Counts>> = Object.create(null);
      for (const [language, translations] of Object.entries(report.translations)) {
        const translated = indexCounts(translations);
        response[language] = {
          ["in input files, not in language " + language]: onlyIn(input, translated),
          ["in " + language + ", not in input files"]: onlyIn(translated, input),
        };
      }

      await writeJsonOrStdout(options.json, response);
    });
}
