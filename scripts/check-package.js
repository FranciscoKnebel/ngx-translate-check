import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import pkg from "../package.json" with { type: "json" };

const directory = mkdtempSync(join(tmpdir(), "ngx-translate-check-package-"));
try {
  const tarball = resolve(pkg.name + "-" + pkg.version + ".tgz");
  execFileSync(process.execPath, [
    process.env.npm_execpath, "install", "--ignore-scripts", "--no-audit", "--no-fund", tarball,
  ], { cwd: directory, stdio: "inherit" });

  const bin = join(directory, "node_modules", ".bin", pkg.name);
  const cli = process.platform === "win32"
    ? [process.execPath, join(directory, "node_modules", pkg.name, pkg.bin[pkg.name])]
    : [bin];
  const run = (...args) => execFileSync(cli[0], [...cli.slice(1), ...args], {
    cwd: directory, encoding: "utf8",
  });
  assert.equal(run("--version").trim(), pkg.version);

  const i18n = join(directory, "src", "assets", "i18n");
  mkdirSync(i18n, { recursive: true });
  writeFileSync(join(i18n, "en.json"), '{"A&B":"translated"}');
  writeFileSync(join(directory, "page.html"), "{{ 'A&amp;B' | translate }}");
  writeFileSync(join(directory, "page.ts"), "translateService.get(['TITLE' as const, dynamic]);");
  const report = JSON.parse(run("files", "."));
  assert.deepEqual(report.input["A&B"], { amount: 1, files: ["page.html"] });
  assert.deepEqual(report.input.TITLE, { amount: 1, files: ["page.ts"] });
  assert.deepEqual(report.translations[join("src", "assets", "i18n", "en.json")], { "A&B": 1 });
} finally {
  rmSync(directory, { recursive: true, force: true });
}
