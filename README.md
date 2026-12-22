# ngx-translate-check

Find missing and unused translation keys in Angular projects that use ngx-translate. Version 2 requires Node.js 24 or newer and JSON translation files.

~~~sh
npm install --global ngx-translate-check
~~~

## Check a project

~~~sh
ngx-translate-check files ./my-angular-project --json report.json
ngx-translate-check diff report.json --base 0
ngx-translate-check diff-input report.json
~~~

Each command writes JSON to stdout. Use `--json <path>` to write a file instead. The CLI appends `.json` if needed. Translation and report files must use UTF-8. A leading byte order mark is optional. Diagnostics go to stderr. A successful comparison exits with code 0 even when it finds differences. Invalid input and file errors produce a nonzero exit code.

### Scan source and translation files

By default, `files` scans `.ts`, `.html`, and `.js` files under the project root. It reads JSON files from `src/assets/i18n` inside the project. Paths in the report follow the input paths. The scanner sorts file names, skips hidden entries and `node_modules`, and follows symlinks. Separate aliases count as separate paths.

~~~sh
ngx-translate-check files ./my-angular-project --i18nPath ./translations --inputTypes ts,html --translateService i18n --json report.json
~~~

| Option | Effect |
| --- | --- |
| `--i18n <folder>` | Read translations from a different folder inside the project. |
| `--i18nPath <path>` | Override the translation folder using an absolute path or a path relative to the working directory. |
| `--inputTypes <types>` | Select comma-separated extensions such as `component.ts,html`. |
| `--i18nTypes <types>` | Select translation file extensions such as `i18n.json`. Contents must still be JSON objects. |
| `--translateService <name>` | Match the service variable or dotted path. Defaults to `translateService`. |

The scanner looks for literal keys in Angular `translate` pipes and calls to `instant`, `get`, `stream`, and `getStreamOnTranslationChange`. It supports multiline pipes, inline templates, Angular control flow, `@let`, and literal array elements. It does not evaluate code or resolve dynamically constructed keys. Review reported unused keys before deleting translations.

For JavaScript and TypeScript files, the CLI loads its own TypeScript parser when it finds a possible service reference or inline template. It reads syntax only. You can scan a project without installing its dependencies or configuring a `tsconfig.json`.

A report for a project scanned from `.` might look like this.

~~~json
{
  "input": {
    "PAGE.TITLE": {
      "amount": 2,
      "files": ["src/page.html", "src/page.ts"]
    }
  },
  "translations": {
    "src/assets/i18n/en.json": { "PAGE.TITLE": 1, "PAGE.SAVE": 1 },
    "src/assets/i18n/fr.json": {}
  }
}
~~~

Each occurrence adds a file path, so a file may appear more than once. Nested translations become dotted keys and array entries use numeric indexes. A null value counts as missing, while an empty string counts as defined. A translation file containing `{}` stays in the report.

### Compare languages

`diff` uses a zero-based index in the report's translation file order. The default is `--base 0`. For the report above it returns the following JSON.

~~~json
[
  {
    "base src/assets/i18n/en.json": { "PAGE.TITLE": 1, "PAGE.SAVE": 1 },
    "compare with src/assets/i18n/fr.json": {}
  }
]
~~~

Each side contains only keys missing from the other file. A single language returns `[]`. Use a negative index to get an array of comparison arrays, one for each base language.

~~~sh
ngx-translate-check diff report.json --base -1 --json all-language-diffs.json
~~~

### Compare project usage with translations

`diff-input` reports keys used in the project but missing from each language, and keys defined in that language but unused in the project.

~~~sh
ngx-translate-check diff-input report.json --json input-diff.json
~~~

### Migrating from v1

- For a non-negative base, `diff` now returns an array containing **every** comparison. Version 1 returned only the first comparison object.
- Both diff commands return objects mapping keys to counts in place of arrays of key paths. Translation counts are 1 for each defined key. Project counts are the number of uses.
- To capture a report in a script, redirect stdout or use `--json`. Progress messages no longer appear in stdout.

## Development

~~~sh
npm ci
npm run verify
~~~

`verify` runs ESLint, builds with strict TypeScript checking, runs the Node.js tests, then packs and installs the CLI in a temporary directory and checks its executable, TypeScript parsing and HTML entity handling. The [CI workflow](.github/workflows/ci.yml) runs these checks on Node.js 24 and 26. For a quick local cycle use `npm test` or `npm run typecheck`.

## Publishing

The [release workflow](.github/workflows/release.yml) uses [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) and provenance. It requires no long-lived npm token.

### Maintainer setup

Protect the default branch (currently `master`) and restrict who can create, move, or delete release tags. Configure the following GitHub environments and npm trusted publishers for `FranciscoKnebel/ngx-translate-check` close to first use because npm expires unverified connections.

| GitHub environment | Allowed refs | npm trusted publisher | npm permission |
| --- | --- | --- | --- |
| `npm` | Default branch and release tags | `promote.yml` | `npm dist-tag` |
| `npm-publish` | Release tags only | `release.yml` | `npm publish` |

Put required reviewers or wait timers on `npm` so that approval happens **before** the workflow checks for draft releases. Keep `npm-publish` free of approval delays. It runs the publication step with a separate identity and read-only repository access.

### Release a stable version

1. Run `npm run release:patch`, `npm run release:minor`, or `npm run release:major` to update both package files without creating a tag. Commit the changes and merge the PR. Skip the bump if the target version is already set.
2. Tag the merged commit on the default branch. For example, run `git tag v2.0.0 <merged-commit>` and `git push origin v2.0.0`.
3. The workflow verifies the tag, package version and ancestry, then builds and tests the tarball with read-only access. Separate jobs publish that tarball to npm and create the GitHub release.

A draft or prerelease for the same tag stops the release check. Resolve it in GitHub before retrying. The workflow leaves existing release notes untouched and accepts an existing stable release. Avoid editing releases while publication is in progress.

To recover from a publication failure, **rerun all jobs** or dispatch the workflow on the same tag with `gh workflow run release.yml --ref v2.0.0`. Publication requires a fresh release check for the current run attempt. If the version already exists on npm, the tarball integrity must match. If only the final GitHub release job failed, you can retry that job alone.

To move `latest`, `next`, or `beta` to an existing stable version, run [Promote npm version](.github/workflows/promote.yml) from the default branch. Select the destination tag and enter the version without a leading `v`.

## Authors

Initial implementation by [Francisco Knebel](https://github.com/FranciscoKnebel). Project idea by [Arthur Jacobs](https://github.com/asjacobs92).

## License

MIT. See [LICENSE](LICENSE).
