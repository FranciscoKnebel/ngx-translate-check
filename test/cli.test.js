import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFile, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const execFileAsync = promisify(execFile);
const projectRoot = dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const cliPath = join(projectRoot, "dist", "main.js");

test("files, diff, and diff-input commands produce the expected report", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-cli-"));
  context.after(() => rm(directory, { recursive: true, force: true }));

  const projectPath = join(directory, "project");
  const sourcePath = join(projectPath, "src");
  const i18nPath = join(directory, "i18n");
  const reportPath = join(directory, "report.json");
  const diffPath = join(directory, "diff.json");
  const diffInputPath = join(directory, "diff-input.json");

  await mkdir(sourcePath, { recursive: true });
  await mkdir(i18nPath, { recursive: true });
  await writeFile(
    join(sourcePath, "component.ts"),
    "this.i18n.instant('COMMON.OK');\nthis.i18n.get('PAGE.TITLE');",
    "utf8",
  );
  await writeFile(
    join(sourcePath, "template.html"),
    "<span>{{ 'PAGE.SAVE'\n | translate }}</span>",
    "utf8",
  );
  await writeFile(
    join(i18nPath, "en.json"),
    JSON.stringify({
      COMMON: { OK: "OK" },
      PAGE: { TITLE: "Title", SAVE: "Save", ONLY_EN: "English only" },
    }),
    "utf8",
  );
  await writeFile(
    join(i18nPath, "pt-BR.json"),
    JSON.stringify({
      COMMON: { OK: "Ok" },
      PAGE: { TITLE: "Título", SAVE: "Salvar", ONLY_PT: "Somente português" },
    }),
    "utf8",
  );

  await execFileAsync(process.execPath, [
    cliPath,
    "files",
    projectPath,
    "--i18nPath",
    i18nPath,
    "--translateService",
    "i18n",
    "--json",
    reportPath,
  ]);

  const report = JSON.parse(await readFile(reportPath, "utf8"));
  assert.deepEqual(Object.keys(report.input).sort(), ["COMMON.OK", "PAGE.SAVE", "PAGE.TITLE"].sort());
  assert.equal(report.input["COMMON.OK"].amount, 1);
  assert.deepEqual(report.translations[join(i18nPath, "en.json")]["PAGE.ONLY_EN"], 1);

  await execFileAsync(process.execPath, [
    cliPath,
    "diff",
    reportPath,
    "--base",
    "0",
    "--json",
    diffPath,
  ]);
  const languageDiffs = JSON.parse(await readFile(diffPath, "utf8"));
  assert.equal(languageDiffs.length, 1);
  const [languageDiff] = languageDiffs;
  assert.deepEqual(languageDiff["base " + join(i18nPath, "en.json")], { "PAGE.ONLY_EN": 1 });
  assert.deepEqual(languageDiff["compare with " + join(i18nPath, "pt-BR.json")], {
    "PAGE.ONLY_PT": 1,
  });

  for (const invalidBase of [
    "1.5", "1junk", "1e2", "0x10", " 1", "1 ", "", "NaN", "9007199254740993",
  ]) {
    await assert.rejects(
      execFileAsync(process.execPath, [cliPath, "diff", reportPath, "--base", invalidBase]),
      { code: 1 },
      `Expected --base ${invalidBase} to be rejected`,
    );
  }

  await execFileAsync(process.execPath, [
    cliPath,
    "diff",
    reportPath,
    "--base",
    "-1",
    "--json",
    diffPath,
  ]);
  assert.equal((JSON.parse(await readFile(diffPath, "utf8"))).length, 2);

  await execFileAsync(process.execPath, [cliPath, "diff-input", reportPath, "--json", diffInputPath]);
  const inputDiff = JSON.parse(await readFile(diffInputPath, "utf8"));
  assert.deepEqual(
    inputDiff[join(i18nPath, "en.json")]["in " + join(i18nPath, "en.json") + ", not in input files"],
    { "PAGE.ONLY_EN": 1 },
  );
});

test("diff includes every comparison for the selected base language", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-diff-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const reportPath = join(directory, "report.json");
  const diffPath = join(directory, "diff.json");
  const translations = {
    "en.json": { COMMON: 1, EN_ONLY: 1 },
    "pt.json": { COMMON: 1, PT_ONLY: 1 },
    "es.json": { COMMON: 1, ES_ONLY: 1 },
  };
  await writeFile(reportPath, JSON.stringify({ input: {}, translations }), "utf8");

  const expected = [
    [
      { "base en.json": { EN_ONLY: 1 }, "compare with pt.json": { PT_ONLY: 1 } },
      { "base en.json": { EN_ONLY: 1 }, "compare with es.json": { ES_ONLY: 1 } },
    ],
    [
      { "base pt.json": { PT_ONLY: 1 }, "compare with en.json": { EN_ONLY: 1 } },
      { "base pt.json": { PT_ONLY: 1 }, "compare with es.json": { ES_ONLY: 1 } },
    ],
    [
      { "base es.json": { ES_ONLY: 1 }, "compare with en.json": { EN_ONLY: 1 } },
      { "base es.json": { ES_ONLY: 1 }, "compare with pt.json": { PT_ONLY: 1 } },
    ],
  ];
  for (const base of [0, 1, 2]) {
    await execFileAsync(process.execPath, [
      cliPath, "diff", reportPath, "--base", String(base), "--json", diffPath,
    ]);
    const comparisons = JSON.parse(await readFile(diffPath, "utf8"));
    assert.deepEqual(comparisons, expected[base]);
  }

  const { stdout } = await execFileAsync(process.execPath, [cliPath, "diff", reportPath, "--base", "-1"]);
  assert.deepEqual(JSON.parse(stdout), expected);

  await writeFile(reportPath, JSON.stringify({
    input: {}, translations: { "en.json": translations["en.json"] },
  }), "utf8");
  await execFileAsync(process.execPath, [
    cliPath, "diff", reportPath, "--base", "0", "--json", diffPath,
  ]);
  assert.deepEqual(JSON.parse(await readFile(diffPath, "utf8")), []);
});

test("stdout is JSON and empty languages participate in both diffs", async (context) => {
  const project = await mkdtemp(join(tmpdir(), "ngx-translate-check-stdout-"));
  context.after(() => rm(project, { recursive: true, force: true }));
  const i18n = join(project, "src", "assets", "i18n");
  await mkdir(i18n, { recursive: true });
  const en = join(i18n, "en.i18n.json");
  const fr = join(i18n, "fr.i18n.json");
  await writeFile(en, '{"__proto__":"OK", "PAGE":{"SAVE":"Save"}}');
  await writeFile(fr, "{}");
  await writeFile(join(i18n, "skip.json"), "invalid");
  const source = join(project, "page.component.ts");
  await writeFile(source, "translateService.get(['__proto__', 'PAGE.SAVE', 'PAGE.SAVE'])");
  await writeFile(join(project, "skip.ts"), "translateService.get('NO')");
  const run = async (...args) => {
    const { stdout } = await execFileAsync(process.execPath, [cliPath, ...args]);
    return JSON.parse(stdout);
  };
  const report = await run("files", project, "--inputTypes", ".component.ts", "--i18nTypes", "i18n.json");
  assert.deepEqual(report.input, {
    ["__proto__"]: { amount: 1, files: [source] },
    "PAGE.SAVE": { amount: 2, files: [source, source] },
  });
  const keys = { ["__proto__"]: 1, "PAGE.SAVE": 1 };
  assert.deepEqual(report.translations, { [en]: keys, [fr]: {} });

  const path = join(project, "report.json");
  await writeFile(path, JSON.stringify(report));
  assert.deepEqual(await run("diff", path), [{ ["base " + en]: keys, ["compare with " + fr]: {} }]);
  const inputDiff = await run("diff-input", path);
  assert.deepEqual(inputDiff[fr]["in input files, not in language " + fr], {
    ["__proto__"]: 1, "PAGE.SAVE": 2,
  });
});

test("rejects malformed reports instead of silently losing keys", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-invalid-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "broken.json");
  for (const [command, report] of [
    ["diff", "{"],
    ["diff", { input: {}, translations: { en: "hello", fr: {} } }],
    ["diff", { input: {}, translations: { en: { HELLO: null } } }],
    ["diff-input", { input: { HELLO: {} }, translations: { en: {} } }],
    ["diff-input", { input: { HELLO: { amount: 1, files: [42] } }, translations: {} }],
  ]) {
    await writeFile(path, typeof report === "string" ? report : JSON.stringify(report));
    await assert.rejects(execFileAsync(process.execPath, [cliPath, command, path]), {
      code: 1, stdout: "", stderr: /broken\.json/,
    });
  }
});

test("reads UTF-8 byte order marks in translations and reports", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-utf8-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const language = join(directory, "en.json");
  const report = join(directory, "report.json");
  await writeFile(language, '\uFEFF{"SAVE":"Save"}');
  const result = await execFileAsync(process.execPath, [cliPath, "files", directory, "--i18nPath", directory]);
  assert.deepEqual(JSON.parse(result.stdout).translations, { [language]: { SAVE: 1 } });

  await writeFile(report, "\uFEFF" + result.stdout);
  const { stdout } = await execFileAsync(process.execPath, [cliPath, "diff-input", report]);
  assert.deepEqual(JSON.parse(stdout)[language]["in " + language + ", not in input files"], { SAVE: 1 });
});

test("reports invalid translations and write failures without emitting a partial report", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-errors-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const translation = join(directory, "en.json");
  const args = [cliPath, "files", directory, "--i18nPath", directory];
  const invalidUtf8 = Buffer.from('{"invalid\xff":"value"}', "latin1");
  for (const invalid of ["{", "[]", "null", invalidUtf8]) {
    await writeFile(translation, invalid);
    await assert.rejects(execFileAsync(process.execPath, args), {
      code: 1, stdout: "", stderr: /en\.json/,
    });
  }
  await writeFile(translation, "{}");
  await assert.rejects(execFileAsync(process.execPath, [...args, "--json", join(directory, "missing", "report")]), {
    code: 1, stdout: "", stderr: /report\.json/,
  });
});

test("fails when redirected stdout cannot accept the complete report", {
  skip: process.platform !== "linux" && "Requires Linux /dev/full and prlimit",
}, async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-stdout-error-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "report.json");
  await writeFile(path, JSON.stringify({ input: {}, translations: { en: { ["K".repeat(4096)]: 1 }, fr: {} } }));
  const args = [process.execPath, cliPath, "diff", path];

  const full = await open("/dev/full", "w");
  context.after(() => full.close());
  const failed = spawnSync(args[0], args.slice(1), { stdio: ["ignore", full.fd, "pipe"], encoding: "utf8" });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /ENOSPC/);

  const limited = await open(join(directory, "limited.json"), "w");
  context.after(() => limited.close());
  const partial = spawnSync("prlimit", ["--fsize=1024:1024", "--", ...args], {
    stdio: ["ignore", limited.fd, "pipe"], encoding: "utf8",
  });
  if (partial.error?.code === "ENOENT") return context.diagnostic("prlimit unavailable");
  assert.equal((await limited.stat()).size, 1024);
  assert.equal(partial.status, 1);
  assert.match(partial.stderr, /EFBIG/);
});
