import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Expression, Node } from 'typescript';

import { extractAngularExpressions } from './angular.js';
import { tokenizeExpression, type Token } from './tokenizer.js';

const serviceMethods = new Set(['instant', 'get', 'stream', 'getStreamOnTranslationChange']);

function isPunctuation(token: Token | undefined, value: string): boolean {
  return token?.type === 'punctuator' && token.value === value;
}

function serviceArgument(tokens: Token[], index: number, path: string[]): number | undefined {
  for (const name of path) {
    if (tokens[index]?.type !== 'identifier' || tokens[index].value !== name) return;
    index++;
    if (isPunctuation(tokens[index], '?') || isPunctuation(tokens[index], '!')) index++;
    if (!isPunctuation(tokens[index], '.')) return;
    index++;
  }

  const method = tokens[index++];
  if (method?.type !== 'identifier' || !serviceMethods.has(method.value)) return;
  if (isPunctuation(tokens[index], '?') && isPunctuation(tokens[index + 1], '.')) index += 2;
  if (isPunctuation(tokens[index], '(')) return index + 1;
}

function endsArgument(tokens: Token[], index: number, closing: string, parentheses: number): boolean {
  while (true) {
    while (isPunctuation(tokens[index], '!')) index++;
    if (parentheses-- === 0) break;
    if (!isPunctuation(tokens[index], ')')) return false;
    index++;
  }
  return isPunctuation(tokens[index], ',') || isPunctuation(tokens[index], closing);
}

function collectArgument(tokens: Token[], start: number, keys: string[], closing: ')' | ']' = ')'): void {
  let index = start;
  while (isPunctuation(tokens[index], '(')) index++;
  const argument = tokens[index];
  if (argument?.type === 'string' && argument.value && endsArgument(tokens, index + 1, closing, index - start)) {
    keys.push(argument.value);
    return;
  }
  // Only the first argument can be an array. Its elements must be individual literals.
  if (closing === ']' || !isPunctuation(argument, '[')) return;

  const elements: string[] = [];
  let depth = 0;
  for (let cursor = index + 1; cursor < tokens.length; cursor++) {
    const token = tokens[cursor];
    if (depth === 0 && isPunctuation(token, ']')) {
      if (endsArgument(tokens, cursor + 1, ')', index - start)) {
        for (const key of elements) keys.push(key);
      }
      return;
    }
    if (depth === 0 && (cursor === index + 1 || isPunctuation(tokens[cursor - 1], ','))) {
      collectArgument(tokens, cursor, elements, ']');
    }
    if (token.type === 'template-open') depth++;
    if (token.type === 'template-close') depth--;
    if (token.type !== 'punctuator') continue;
    if ('[({'.includes(token.value)) depth++;
    if ('])}'.includes(token.value)) depth--;
  }
}

// A colon can introduce a pipe argument, an object value or a ternary branch.
// Only inspect operators at the same nesting level as the colon.
function isPipeArgument(tokens: Token[], colon: number): boolean {
  let depth = 0;
  let unmatchedColons = 0;
  let foundPipe = false;
  for (let index = colon - 1; index >= 0; index--) {
    const token = tokens[index];
    if (token.type === 'template-close') depth++;
    if (token.type === 'template-open' && --depth < 0) break;
    if (token.type !== 'punctuator') continue;
    const op = token.value;
    if (')]}'.includes(op)) depth++;
    if ('([{'.includes(op) && --depth < 0) break;
    if (depth > 0) continue;
    if (op === ',' || op === ';' || (op === ':' && foundPipe)) break;
    // Match complete ternaries in an earlier argument before deciding
    // whether the current colon introduces a ternary's false branch.
    if (op === ':') unmatchedColons++;
    const optionalChain = isPunctuation(tokens[index + 1], '.') && !/^\d$/.test(tokens[index + 2]?.value);
    if (op === '?' && !optionalChain &&
        !isPunctuation(tokens[index + 1], '?') && !isPunctuation(tokens[index - 1], '?')) {
      if (unmatchedColons === 0) return false;
      unmatchedColons--;
    }
    if (op === '|' && !isPunctuation(tokens[index - 1], '|') && !isPunctuation(tokens[index + 1], '|')) {
      foundPipe = true;
    }
  }
  return foundPipe;
}

function isPipeLiteral(tokens: Token[], index: number): boolean {
  let left = index - 1;
  let right = index + 1;
  while (isPunctuation(tokens[left], '(') && isPunctuation(tokens[right], ')')) {
    left--;
    right++;
  }
  if (!isPunctuation(tokens[right], '|') || tokens[right + 1]?.type !== 'identifier' ||
      tokens[right + 1].value !== 'translate') return false;

  // Reject suffixes of expressions like prefix + '.TITLE' | translate.
  const before = tokens[left];
  if (!before || before.type === 'template-open') return true;
  if (before.type === 'identifier') {
    if (before.value !== 'of') return false;
    // @for (item of expr) and *ngFor="let item; of expr" are iteration
    // clauses. A call such as displayNames.of('en') is a dynamic value.
    const previous = tokens[left - 1];
    if (left === 1) return previous.type === 'identifier';
    return tokens[0].type === 'identifier' && tokens[0].value === 'let' &&
      ((left === 2 && previous.type === 'identifier') || isPunctuation(previous, ';') || isPunctuation(previous, ','));
  }
  if (before.type !== 'punctuator') return false;
  if (before.value === '?') return !isPunctuation(tokens[left - 1], '?');
  if (before.value === ':') return !isPipeArgument(tokens, left);
  return '([{;,'.includes(before.value);
}

function collectTemplate(template: string, servicePath: string[], keys: string[]): void {
  for (const expression of extractAngularExpressions(template)) {
    const tokens = tokenizeExpression(expression);
    for (const [index, token] of tokens.entries()) {
      if (token.type === 'string' && token.value && isPipeLiteral(tokens, index)) {
        keys.push(token.value);
      } else if (token.type === 'identifier' && token.value === servicePath[0]) {
        const argument = serviceArgument(tokens, index, servicePath);
        if (argument !== undefined) collectArgument(tokens, argument, keys);
      }
    }
  }
}

// Load the compiler only for candidate source files. HTML and report-only
// commands do not need to initialize TypeScript or resolve a project.
const load = createRequire(import.meta.url);

function collectSource(fileName: string, source: string, servicePath: string[], keys: string[]): void {
  const ts: typeof import('typescript') = load('typescript');

  function unwrap(expression: Expression): Expression {
    while (ts.isParenthesizedExpression(expression) || ts.isNonNullExpression(expression) ||
           ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression) ||
           ts.isTypeAssertionExpression(expression)) {
      expression = expression.expression;
    }
    return expression;
  }

  function matchesService(expression: Expression): boolean {
    for (let index = servicePath.length - 1; index >= 0; index--) {
      expression = unwrap(expression);
      if (ts.isPropertyAccessExpression(expression)) {
        if (expression.name.text !== servicePath[index]) return false;
        expression = expression.expression;
      } else {
        if (index !== 0) return false;
        if (expression.kind === ts.SyntaxKind.ThisKeyword) return servicePath[0] === 'this';
        return ts.isIdentifier(expression) && expression.text === servicePath[0];
      }
    }
    return true;
  }

  function collectLiteral(expression: Expression): void {
    const value = unwrap(expression);
    if (ts.isStringLiteralLike(value) && value.text) keys.push(value.text);
  }

  // Minified bundles can have thousands of chained expressions. Walk them
  // iteratively and push children in reverse to keep source order.
  const pending: Node[] = [ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest)];
  const children: Node[] = [];
  const append = (child: Node): void => { children.push(child); };
  while (pending.length) {
    const node = pending.pop()!;
    if (ts.isCallExpression(node) && node.arguments.length) {
      const callee = unwrap(node.expression);
      if (ts.isPropertyAccessExpression(callee) && serviceMethods.has(callee.name.text) &&
          matchesService(callee.expression)) {
        const argument = unwrap(node.arguments[0]);
        if (ts.isArrayLiteralExpression(argument)) {
          for (const element of argument.elements) collectLiteral(element);
        } else {
          collectLiteral(argument);
        }
      }
    } else if (ts.isPropertyAssignment(node) &&
               (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === 'template') {
      const value = unwrap(node.initializer);
      if (ts.isStringLiteralLike(value)) collectTemplate(value.text, servicePath, keys);
    }
    ts.forEachChild(node, append);
    for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]);
    children.length = 0;
  }
}

export function parseFile(fileName: string, translateServiceName = 'translateService'): string[] {
  const source = readFileSync(fileName, 'utf8');
  const servicePath = translateServiceName.trim().split(/\s*\.\s*/);
  const keys: string[] = [];
  if (/\.html?$/i.test(fileName)) {
    collectTemplate(source, servicePath, keys);
    return keys;
  }

  // A templateUrl points to a separately scanned file. Only an inline
  // template or a possible service reference needs the TypeScript parser.
  if (!source.includes(servicePath[0]) && !/\btemplate\b/.test(source)) return keys;
  collectSource(fileName, source, servicePath, keys);
  return keys;
}
