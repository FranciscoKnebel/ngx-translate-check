import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { getProjectFiles, getTranslationFiles, parseFile, parseTranslation } from "../dist/utils/files.js";

test("finds ngx-translate pipe keys across line breaks", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-parser-"));
  context.after(() => rm(directory, { recursive: true, force: true }));

  const htmlFile = join(directory, "template.html");
  await writeFile(
    htmlFile,
    "<div>{{ 'MULTILINE.PIPE'\n |\n translate }}</div>",
    "utf8",
  );

  assert.deepEqual(parseFile(htmlFile), ["MULTILINE.PIPE"]);
});

test("finds TranslateService calls using the default and custom variable names", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-service-"));
  context.after(() => rm(directory, { recursive: true, force: true }));

  const typescriptFile = join(directory, "component.ts");
  const source = [
    "this.translateService.instant('ERROR_UNKNOWN');",
    "this.i18n.get(",
    '  "PROFILE.TITLE",',
    "  { name: 'Ada' }",
    ");",
    "this.i18n.stream('STATUS.ACTIVE');",
    "this.i18n.getStreamOnTranslationChange('WELCOME');",
    "otherService.instant('NOT_A_TRANSLATION');",
  ].join("\n");
  await writeFile(typescriptFile, source, "utf8");

  assert.deepEqual(
    parseFile(typescriptFile, "i18n").sort(),
    ["PROFILE.TITLE", "STATUS.ACTIVE", "WELCOME"].sort(),
  );
  assert.deepEqual(parseFile(typescriptFile).sort(), ["ERROR_UNKNOWN"].sort());
});

test("lists supported project files but skips dependencies and hidden caches", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-files-"));
  context.after(() => rm(directory, { recursive: true, force: true }));

  await writeFile(join(directory, "component.ts"), "", "utf8");
  await writeFile(join(directory, "template.html"), "", "utf8");
  await writeFile(join(directory, "ignored.js"), "", "utf8");
  await mkdir(join(directory, "node_modules"));
  await writeFile(join(directory, "node_modules", "ignored.ts"), "", "utf8");
  await mkdir(join(directory, ".angular"));
  await writeFile(join(directory, ".angular", "cached.ts"), "", "utf8");
  await mkdir(join(directory, ".cache"));
  await writeFile(join(directory, ".cache", "cached.html"), "", "utf8");
  await writeFile(join(directory, ".hidden.ts"), "", "utf8");

  assert.deepEqual(
    await getProjectFiles(directory, ["ts", "html"]),
    [join(directory, "component.ts"), join(directory, "template.html")],
  );
});

test("follows symlinked files and directories without looping", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-links-"));
  context.after(() => rm(directory, { recursive: true, force: true }));

  const project = join(directory, "project");
  const externalSource = join(directory, "external-source");
  await mkdir(project);
  await mkdir(externalSource);
  await writeFile(join(externalSource, "feature.ts"), "", "utf8");
  await writeFile(join(directory, "standalone.html"), "", "utf8");
  await symlink(externalSource, join(project, "linked-source"), "dir");
  await symlink(externalSource, join(project, "another-linked-source"), "dir");
  await symlink(join(directory, "standalone.html"), join(project, "linked.html"), "file");
  await symlink(project, join(externalSource, "cycle"), "dir");
  await symlink(join(project, "missing.ts"), join(project, "broken.ts"), "file");

  assert.deepEqual(await getProjectFiles(project), [
    join(project, "linked-source", "feature.ts"),
    join(project, "another-linked-source", "feature.ts"),
    join(project, "linked.html"),
  ].sort());

  const translations = join(directory, "translations");
  await mkdir(translations);
  await writeFile(join(directory, "en.json"), "{}", "utf8");
  await symlink(join(directory, "en.json"), join(translations, "en.json"), "file");
  assert.deepEqual(await getTranslationFiles(translations), [join(translations, "en.json")]);
});

test("flattens nested translation keys", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-json-"));
  context.after(() => rm(directory, { recursive: true, force: true }));

  const translationFile = join(directory, "en.json");
  await writeFile(
    translationFile,
    JSON.stringify({ PAGE: { TITLE: "Title", SAVE: "Save" }, COMMON: { OK: "OK" } }),
    "utf8",
  );

  assert.deepEqual({ ...(await parseTranslation(translationFile)) }, {
    "PAGE.TITLE": "Title",
    "PAGE.SAVE": "Save",
    "COMMON.OK": "OK",
  });
});

test("extracts complete literals without counting dynamic fragments", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-literal-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "component.ts");
  await writeFile(source, [
    "this.i18n.instant('PREFIX.' + code);",
    "this.i18n.get(['A.' + locale, 'OK', key, [nested, 'SKIP'], transform('ARG'), 'STATIC' as const]);",
    "this.i18n.get('LOWER'.toLowerCase());",
    "this.i18n.get(['DYNAMIC'].map(key => key + locale));",
    "this.i18n?.get<string>('TYPED' as string, params);",
    "this.i18n.get?.('OPTIONAL');",
    "this.i18n.instant(('PAREN'));",
    "const settings = {template: `{{ locale + '.title' | translate }} {{ 'INLINE' | translate }}`};",
  ].join("\n"));
  assert.deepEqual(parseFile(source, "this.i18n").sort(),
    ["OK", "STATIC", "TYPED", "OPTIONAL", "PAREN", "INLINE"].sort());
});

test("keeps Angular expression boundaries and quoted delimiters intact", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-expressions-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const html = join(directory, "page.html");
  await writeFile(html, [
    "{{ translateService }} {{ .get('NOT_A_CALL') }}",
    "{{ 'BEFORE}}AFTER' | translate }}",
    "@let label = 'TXT;KEY' | translate;",
    "@if (x && translateService.instant('A)B')) { {{ ('OK') | translate }} }",
    "<span title=\"{{ 'ATTRIBUTE}}' | translate }}\"></span>",
    "{{ prefix + 'SUFFIX' | translate }}",
    "{{ show ? ('YES' | translate) : ('NO' | translate) }}",
  ].join("\n"));
  assert.deepEqual(parseFile(html).sort(),
    ["BEFORE}}AFTER", "TXT;KEY", "A)B", "OK", "ATTRIBUTE}}", "YES", "NO"].sort());
});

test("respects type assertions while rejecting concatenated keys", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-types-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "typed.ts");
  await writeFile(file, [
    "translateService.get(['A', 'B'] as string[]);",
    "translateService.get('SAVE' satisfies TranslationKey);",
    "translateService.instant('CANCEL' as Messages.TranslationKey);",
    "translateService.get((['ARRAY'] as const) satisfies readonly string[]);",
    "translateService.get('KEYOF' as keyof typeof translations);",
    "translateService.get('INDEX' as Messages['key']);",
    "translateService.get('SATISFIES' satisfies keyof Messages);",
    "translateService.get('UNION' as 'UNION' | 'OTHER');",
    "translateService.get('PREFIX' as string + code);",
    "translateService.get(['X' as string + code, 'VALID' satisfies Messages.Key]);",
  ].join("\n"));
  assert.deepEqual(parseFile(file), [
    "A", "B", "SAVE", "CANCEL", "ARRAY", "KEYOF", "INDEX", "SATISFIES", "UNION", "VALID",
  ]);
});

test("recognizes encoded quotes when finding Angular expression boundaries", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-entities-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const html = join(directory, "page.html");
  await writeFile(html, [
    "{{ &quot;https://wiki&quot; | translate }} {{ 'NEXT' | translate }}",
    "{{ &#34;A(B&#34; | translate }}",
    "@let x = &apos;A;B&apos; | translate;",
    "@if (translateService.instant(&#x22;A)B&#x22;)) { }",
    "{{ fallback ?? 'DYNAMIC' | translate }}",
    "{{ status === 'valid' | translate }}",
    "{{ show ? 'SHOW' | translate : 'HIDE' | translate }}",
  ].join("\n"));
  assert.deepEqual(parseFile(html), ["https://wiki", "NEXT", "A(B", "A;B", "A)B", "SHOW", "HIDE"]);
});

test("null translations are missing and empty strings are present", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-null-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "en.json");
  await writeFile(file, '{"SAVE":null,"OK":"","LIST":["One",null,"Three"]}');
  assert.deepEqual({ ...await parseTranslation(file) }, { OK: "", "LIST.0": "One", "LIST.2": "Three" });
});

test("regular expressions and division do not hide later template keys", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-regex-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const html = join(directory, "page.html");
  await writeFile(html, [
    "{{ name.replace(/'/g, '') }} {{ 'NEXT' | translate }}",
    "{{ /[(]/.test(choice) }} {{ 'AFTER' | translate }}",
    "@if (/[/)]/.test(choice)) { {{ 'BLOCK' | translate }} }",
    "{{ total / count }} {{ 'DIVISION' | translate }}",
    "{{ total! / count }} {{ 'NON_NULL' | translate }}",
    "{{ total / count / units }} {{ 'CHAIN' | translate }}",
  ].join("\n"));
  assert.deepEqual(parseFile(html), ["NEXT", "AFTER", "BLOCK", "DIVISION", "NON_NULL", "CHAIN"]);
});

test("applies the same literal rules to standalone keys and array elements", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-elements-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "typed.ts");
  await writeFile(file, [
    "translateService.instant('DIRECT'!);",
    "translateService.get([('ONE'), ('TWO' as const), 'THREE', 'FOUR'!]);",
    "translateService.get([('NOT.' + id), callback('ARG'), ('PREFIX') + id]);",
    "translateService.get(['LABEL', `prefix.${a, 'PART', b}`, 'NEXT']);",
    "translateService.get('KEY' as string & { readonly brand?: true });",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["DIRECT", "ONE", "TWO", "THREE", "FOUR", "LABEL", "NEXT", "KEY"]);
});

test("handles quoted template properties and literal backslashes in HTML attributes", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-template-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "component.ts");
  const html = join(directory, "component.html");
  await writeFile(file, [
    "@Component({ 'template': `<span>{{ 'INLINE' | translate }}</span>` }) class C {}",
    "const example = show ? 'template' : `{{ 'IGNORE' | translate }}`;",
  ].join("\n"));
  await writeFile(html, String.raw`<input title="directory\" [placeholder]="'LABEL' | translate"> {{ 'NEXT' | translate }}`);
  assert.deepEqual(parseFile(file), ["INLINE"]);
  assert.deepEqual(parseFile(html), ["LABEL", "NEXT"]);
});

test("line comments in interpolations stop at the closing braces", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-comments-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "{{ user.name // 'IGNORED' | translate }}",
    "<button>{{ 'PAGE.TITLE' | translate }}</button>",
    "{{ translateService.instant('PAGE.SAVED') // display name }} {{ 'NEXT' | translate }}",
    "<span title=\"{{ label // note }} {{ 'TOOLTIP' | translate }}\"></span>",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["PAGE.TITLE", "PAGE.SAVED", "NEXT", "TOOLTIP"]);
});

test("template literal types preserve static keys without accepting dynamic values", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-type-templates-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "component.ts");
  await writeFile(file, [
    "translateService.instant('PAGE.TITLE' satisfies `PAGE.${string}`);",
    "translateService.get(['PAGE.SAVE', 'PAGE.CANCEL'] satisfies `PAGE.${string}`[]);",
    "translateService.get('PAGE.BUTTON.OK' as `${string}.${`BUTTON.${string}`}`);",
    "translateService.get(('PAGE.' as `PAGE.${string}`) + action);",
    "translateService.get(`PAGE.${action}` satisfies `PAGE.${string}`);",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["PAGE.TITLE", "PAGE.SAVE", "PAGE.CANCEL", "PAGE.BUTTON.OK"]);
});

test("ignores arguments to a preceding pipe while keeping nested literal translations", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-pipes-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "{{ count | i18nPlural:labels:('en') | translate }}",
    "{{ today | date:'short':'UTC' | translate }}",
    "{{ count | i18nPlural:config?.labels:'fr' | translate }}",
    "{{ count | format:('ARG' | translate) }}",
    "{{ flag ? ('YES' | translate) : 'NO' | translate }}",
    "{{ { title: 'TITLE' | translate } }}",
    "{{ value | format:{ title: 'NESTED' | translate } }}",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["ARG", "YES", "NO", "TITLE", "NESTED"]);
});

test("trailing comments respect Angular block and declaration delimiters", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-block-comments-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "@if (loggedIn // user state) { {{ 'SAVE' | translate }} }",
    "@switch (theme // selected) { @case ('dark') { {{ 'DARK' | translate }} } }",
    "@let title = 'LABEL' | translate // title; {{ 'NEXT' | translate }}",
    "<footer>{{ 'HELP' | translate }}</footer>",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["SAVE", "DARK", "LABEL", "NEXT", "HELP"]);
});

test("a ternary in a preceding pipe argument does not change which value gets translated", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-ternary-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "{{ count | i18nPlural:compact ? shortLabels : longLabels:('en') | translate }}",
    "{{ count | i18nPlural:old ? compact ? a : b : c:'fr' | translate }}",
    "{{ count | format:compact ? 'A' : 'B' | translate }}",
    "{{ flag ? 'X' : flag2 ? 'Y' : 'Z' | translate }}",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["B", "Z"]);
});

test("accepts imported and multiline union types without counting runtime fragments", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-import-types-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "component.ts");
  await writeFile(file, [
    "translateService.instant('TITLE' satisfies keyof typeof import('./assets/i18n/en.json'));",
    "translateService.get(['SAVE'] satisfies import('./keys').TranslationKey[]);",
    "translateService.instant('PAGE.TITLE' satisfies",
    "  | `PAGE.${string}`",
    "  | `FORM.${string}`);",
    "translateService.instant('PREFIX.' as import('./keys').TranslationKey + id);",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["TITLE", "SAVE", "PAGE.TITLE"]);
});

test("distinguishes a block opening brace from an adjacent interpolation", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-compact-blocks-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "@if (ok) {{{ 'A' | translate }}!} @else {{{ 'B' | translate }}!}",
    "@for (item of items; track item) {{{ 'ITEM' | translate }}!} @empty {{{ 'EMPTY' | translate }}!}",
    "@switch (theme) {@case ('dark') {{{ 'DARK' | translate }}!} @default {{{ 'DEFAULT' | translate }}!}}",
    "@defer {{{ 'CONTENT' | translate }}!} @placeholder {{{ 'WAIT' | translate }}!}",
    "{{{title: 'OBJECT' | translate}.title}} {{ 'NEXT' | translate }}",
  ].join("\n"));
  assert.deepEqual(parseFile(file), [
    "A", "B", "ITEM", "EMPTY", "DARK", "DEFAULT", "CONTENT", "WAIT", "OBJECT", "NEXT",
  ]);
});

test("Angular comments last to the end of the expression across line breaks", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-multiline-comments-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "{{ name // note\n it's local }} {{ 'AFTER' | translate }}",
    "{{ name // note\n + translateService.get('IGNORED') }}",
    "<div [title]=\"label // note\n + translateService.get('ALSO_IGNORED')\">{{ 'TITLE' | translate }}</div>",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["AFTER", "TITLE"]);
});

test("distinguishes iteration, method calls and leading-dot decimals in pipe inputs", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-pipe-context-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "{{ displayNames.of('en') | translate }} {{ of('fr') | translate }}",
    "@for (item of ('ITEMS') | translate; track item) {}",
    "<span *ngFor=\"let item of 'LIST' | translate\"></span>",
    "{{ value | format:flag ? .5 : 'DECIMAL' | translate }}",
    "{{ value | format:options?.name:'de' | translate }}",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["ITEMS", "LIST", "DECIMAL"]);
});

test("type arguments cannot close on an arrow or supply array keys", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-type-arguments-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "component.ts");
  await writeFile(file, [
    "translateService.instant('TITLE' satisfies keyof ReturnType<() => typeof keys>);",
    "translateService.get<ReturnType<() => string>>('CALL');",
    "translateService.get(['en.PAGE.SAVE' satisfies KeyFor<'en', 'PAGE', 'SAVE'>, 'AFTER']);",
    "translateService.get([dynamic as KeyFor<'en', 'HIDDEN', 'KEY'>, 'END']);",
    "translateService.get([makeKey<'en', 'OMIT', 'KEY'>(), 'LAST']);",
    "translateService.get([a < b ? x : y, 'BETWEEN', c > (d) ? x : y]);",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["TITLE", "CALL", "en.PAGE.SAVE", "AFTER", "END", "LAST", "BETWEEN"]);
});

test("comparisons in typed and dynamic array elements keep adjacent literal keys", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-comparisons-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "component.ts");
  await writeFile(file, [
    "translateService.get(['TITLE', balance as number <= 0 ? debit : credit, 'HELP']);",
    "translateService.get([n < 3 && first || second, 'COUNT', m > (limit - 1) ? on : off]);",
    "translateService.get([makeKey<'en', 'OMIT', 'KEY'>(), 'AFTER']);",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["TITLE", "HELP", "COUNT", "AFTER"]);
});

test("recognizes iteration after a microsyntax separator and after a commented clause", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-iteration-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "<span *ngFor=\"let item; of 'ITEMS' | translate\"></span>",
    "<span *ngFor=\"let item, of ('OPTIONS') | translate\"></span>",
    "@for (item of items // note\n; track item.id || translateService.instant('UNKNOWN')) {}",
    "@for (item of translateService.get('A;B') // ignore translateService.get('IGNORE')\n; track translateService.instant('ROW')) {}",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["ITEMS", "OPTIONS", "UNKNOWN", "A;B", "ROW"]);
});

test("deep JavaScript expression chains preserve call order without recursive traversal", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-deep-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "bundle.js");
  await writeFile(file, "translateService.get('FIRST')," + "fn(),".repeat(15000) + "translateService.get('LAST');");
  assert.deepEqual(parseFile(file), ["FIRST", "LAST"]);
});

test("paths and punctuation in block comments cannot hide later template keys", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-comment-paths-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "@if (user // path: /users) { {{ 'PROFILE' | translate }} }",
    "{{ 'HELP' | translate }}",
    "@for (item of items // example: /items (old)\n; track translateService.instant('ROW')) {}",
    "@if (items // status: [open) { {{ 'OPEN' | translate }} }",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["PROFILE", "HELP", "ROW", "OPEN"]);
});

test("only a top-level iteration clause introduces a translated iterable", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-loop-inputs-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "<li *ngFor=\"let i = index; let row of 'ROWS' | translate\"></li>",
    "<li *ngFor=\"let item of combine(rows, of('en') | translate)\"></li>",
    "<li *ngFor=\"let item; index as i; of ('MORE') | translate\"></li>",
    "<li *ngFor=\"let item of [items, of('fr') | translate]\"></li>",
    "<li *ngFor=\"let row = $implicit of 'DEFAULTS' | translate\"></li>",
    "@for ((item of 'ITERABLE' | translate); track item) {}",
    "{{ typeof of('de') | translate }}",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["ROWS", "MORE", "DEFAULTS", "ITERABLE"]);
});

test("private service fields match their configured names with or without the hash", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-private-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "component.ts");
  await writeFile(file, [
    "class C {",
    "  #translateService = inject(TranslateService);",
    "  #other = inject(TranslateService);",
    "  label = this.#translateService.instant('TITLE');",
    "  other = this.#other.get('OTHER');",
    "}",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["TITLE"]);
  assert.deepEqual(parseFile(file, "#translateService"), ["TITLE"]);
  assert.deepEqual(parseFile(file, "this.translateService"), ["TITLE"]);
  assert.deepEqual(parseFile(file, "other"), ["OTHER"]);
});

test("escaped identifiers and quoted template names survive the source prefilter", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-escaped-identifiers-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "component.js");
  await writeFile(file, [
    String.raw`const meta = { templateUrl: './profile.html' };`,
    String.raw`function init() { this.tradu\u00e7\u00e3o.get('PROFILE'); }`,
    String.raw`const first = { templat\u0065: "{{ 'PAGE' | translate }}" };`,
    String.raw`const second = { "templ\x61te": "{{ 'BANNER' | translate }}" };`,
  ].join("\n"));
  assert.deepEqual(parseFile(file, "tradução"), ["PROFILE", "PAGE", "BANNER"]);
});

test("unterminated literals in incomplete source do not supply keys", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-incomplete-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.ts");
  await writeFile(file, "translateService.instant('BEFORE');\ntranslateService.get('UNFINISHED");
  assert.deepEqual(parseFile(file), ["BEFORE"]);
});

test("a semicolon ends the block parameter even with unmatched parentheses in a comment", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-block-separator-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "@for (row of rows // TODO :(\n; track row.id) { {{ 'ROW' | translate }} }",
    "<footer>{{ 'FOOTER' | translate }}</footer>",
    "@for (row of translateService.get('WITH;SEMI') // note (\n; track translateService.instant('TRACK')) {}",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["ROW", "FOOTER", "WITH;SEMI", "TRACK"]);
});

test("structural directive keys separate pipe inputs with optional colons and separators", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-microsyntax-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "<li *ngFor=\"let row; index as i of 'ROWS' | translate\"></li>",
    "<ng-container *ngTemplateOutlet=\"card; context 'PROFILE' | translate\"></ng-container>",
    "<div *select=\"source from ('FIRST') | translate next: 'SECOND' | translate\"></div>",
    "<div *select=\"source | async as row, from 'THIRD' | translate\"></div>",
    "<li *ngFor=\"let row of fetch('en') | translate\"></li>",
    "<div *select=\"source from combine(items, of('de') | translate)\"></div>",
    "<div *ngIf=\"records | format:'fr' | translate\"></div>",
    "<div *ngIf=\"typeof load('es') | translate\"></div>",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["ROWS", "PROFILE", "FIRST", "SECOND", "THIRD"]);
});

test("directive expressions distinguish prefix negation from postfix non-null assertions", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-directive-operators-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "<div *ngIf=\"!translateService.instant('VISIBLE')\"></div>",
    "<div *ngIf=\"!lookup('ARGUMENT') | translate\"></div>",
    "<div *select=\"data! from ('OPTIONS'!) | translate\"></div>",
    "{{ 'TITLE'! | translate }}",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["VISIBLE", "OPTIONS", "TITLE"]);
});

test("comments in parenthesized loops preserve the last token of the iterable", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-loop-comments-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "@for ((row of 'ROWS' | translate // list\n); track row) {}",
    "@for ((item of translateService.get('ITEMS') // name\n); track item) {}",
    "@for ((entry of lookup('ARGUMENT') | translate // entries\n); track entry) {}",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["ROWS", "ITEMS"]);
});

test("quoted structural binding keys keep service calls separate from dynamic pipe inputs", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-quoted-bindings-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "<ng-container *ngTemplateOutlet=\"card; 'context' translateService.instant('PROFILE')\"></ng-container>",
    "<ng-container *ngTemplateOutlet=\"card; 'context' lookup('language') | translate\"></ng-container>",
    "<div *select=\"source 'custom'-'key': 'LABEL' | translate\"></div>",
    "<div *select=\"source; 'in' 'ITEMS' | translate\"></div>",
    "<div *ngIf=\"'ORDINARY' | translate\"></div>",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["PROFILE", "LABEL", "ITEMS", "ORDINARY"]);
});

test("Angular spreads allow literal pipe inputs without accepting dynamic fragments", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-spreads-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "@let columns = [...'COLUMNS' | translate];",
    "{{ format(...('LABELS') | translate) }}",
    "{{ {...'OPTIONS' | translate} }}",
    "{{ [...lookup('ARGUMENT') | translate] }}",
    "{{ [...prefix + 'SUFFIX' | translate] }}",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["COLUMNS", "LABELS", "OPTIONS"]);
});

test("deferred block conditions expose only their literal translation inputs", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-defer-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "@defer (when 'VISIBLE' | translate; prefetch when 'READY' | translate) {}",
    "@defer (hydrate when ('HYDRATE') | translate) { <span>Loading</span> }",
    "@defer (when lookup('ARGUMENT') | translate) {}",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["VISIBLE", "READY", "HYDRATE"]);
});

test("tagged templates in structural directives leave the following binding intact", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-tagged-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "<ng-container *ngTemplateOutlet=\"tpl`user` context translateService.instant('PROFILE')\"></ng-container>",
    "<ng-container *ngTemplateOutlet=\"tpl`user` context lookup('language') | translate\"></ng-container>",
    "<div *select=\"tpl`user.${id}` from `LABEL` | translate\"></div>",
    "{{ translateService.get([`ONE`, `DYNAMIC.${id}`, tag`ARG`, 'TWO']) }}",
    "{{ tag`IGNORE` | translate }} {{ `LITERAL` | translate }}",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["PROFILE", "LABEL", "ONE", "TWO", "LITERAL"]);
});

test("structural binding names accept backticks where an expression cannot continue", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-binding-names-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "<ng-container *ngTemplateOutlet=\"card; `context` translateService.instant('PROFILE')\"></ng-container>",
    "<ng-container *ngTemplateOutlet=\"card; `context` lookup('language') | translate\"></ng-container>",
    "<li *ngFor=\"let row; `of` 'ROWS' | translate\"></li>",
    "<li *ngFor=\"let row `of` 'ITEMS' | translate\"></li>",
    "<div *select=\"source as data `custom`-`key` 'LABEL' | translate\"></div>",
    "<div *select=\"source | async `from` 'ASYNC' | translate\"></div>",
    "<div *select=\"source | async in: 'OPTIONS' | translate\"></div>",
    "<div *select=\"source | async instanceof lookup('type') | translate\"></div>",
    "<div *select=\"source | format:tag`user` from 'TAGGED' | translate\"></div>",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["PROFILE", "ROWS", "ITEMS", "LABEL", "ASYNC", "OPTIONS", "TAGGED"]);
});

test("as can name an input after a separator or declaration and alias a preceding expression", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-binding-alias-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "<div *render=\"item; as: `TITLE` | translate\"></div>",
    "<div *render=\"item; as: `h2` context translateService.instant('SAVE')\"></div>",
    "<div *render=\"item; as: `h2` context lookup('language') | translate\"></div>",
    "<div *render=\"item, as `CAPTION` | translate\"></div>",
    "<div *render=\"let row as `ROWS` | translate\"></div>",
    "<div *render=\"item as row as: `ITEM` | translate\"></div>",
    "<div *render=\"item | async as alias from `NAME` | translate\"></div>",
    "<div *render=\"let row; index as i as: 'LABEL' | translate\"></div>",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["TITLE", "SAVE", "CAPTION", "ROWS", "ITEM", "NAME", "LABEL"]);
});

test("operator-like properties and numeric literals can end structural directive inputs", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "ngx-translate-check-binding-values-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "page.html");
  await writeFile(file, [
    "<div *select=\"templates.in context translateService.instant('PROFILE')\"></div>",
    "<div *select=\"templates?.typeof context lookup('language') | translate\"></div>",
    "<div *select=\"entry | in context 'PIPE' | translate\"></div>",
    "<div *select=\"entry || typeof lookup('type') | translate\"></div>",
    "<div *select=\"1e3 context 'THOUSAND' | translate\"></div>",
    "<div *select=\"1_000 context translateService.get('COUNT')\"></div>",
    "<div *select=\".5e-2 context 'FRACTION' | translate\"></div>",
    "<div *select=\"name in lookup('k') | translate\"></div>",
    "<div *select=\"in context 'PRIMARY' | translate\"></div>",
    "<div *select=\"flag && in context 'FLAG' | translate\"></div>",
  ].join("\n"));
  assert.deepEqual(parseFile(file), ["PROFILE", "PIPE", "THOUSAND", "COUNT", "FRACTION", "PRIMARY", "FLAG"]);
});
