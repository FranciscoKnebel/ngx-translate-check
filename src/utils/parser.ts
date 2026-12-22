import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Expression, Node } from 'typescript';

import { extractAngularExpressions, type AngularExpression } from './angular.js';
import { tokenizeExpression, type Token } from './tokenizer.js';

const serviceMethods = new Set(['instant', 'get', 'stream', 'getStreamOnTranslationChange']);

function isPunctuation(token: Token | undefined, value: string): boolean {
  return token?.type === 'punctuator' && token.value === value;
}

function literalKey(token: Token | undefined): string | undefined {
  // Templates with substitutions have no static text value.
  return token?.type === 'string' || token?.type === 'template' ? token.value : undefined;
}

function nestingChange(token: Token): number {
  if (token.type === 'template-open') return 1;
  if (token.type === 'template-close') return -1;
  if (token.type !== 'punctuator') return 0;
  if ('[({'.includes(token.value)) return 1;
  if ('])}'.includes(token.value)) return -1;
  return 0;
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
  const key = literalKey(argument);
  if (key && endsArgument(tokens, index + 1, closing, index - start)) {
    keys.push(key);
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
    depth += nestingChange(token);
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
    depth -= nestingChange(token);
    if (depth < 0) break;
    if (depth > 0 || token.type !== 'punctuator') continue;
    const op = token.value;
    if (op === ',' || op === ';' || (op === ':' && foundPipe)) break;
    // Match complete ternaries in an earlier argument before deciding
    // whether the current colon introduces a ternary's false branch.
    if (op === ':') unmatchedColons++;
    if (op === '?' && !isPunctuation(tokens[index + 1], '.') &&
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

function isRelationalOperator(token: Token): boolean {
  return token.type === 'identifier' && (token.value === 'in' || token.value === 'instanceof');
}

// An operand can still take a tagged template or a relational operator.
// A pipe name can take an alias. A separator or declaration starts a new binding.
type DirectiveTail = 'incomplete' | 'operand' | 'pipe' | 'binding';

function directiveTail(tokens: Token[], index: number, previous: DirectiveTail): DirectiveTail {
  const token = tokens[index];
  if (token.type === 'identifier') {
    if (isPunctuation(tokens[index - 1], '.')) return 'operand';
    if (isPunctuation(tokens[index - 1], '|') && !isPunctuation(tokens[index - 2], '|')) return 'pipe';
    // Angular also accepts "in" as a value where it expects an operand.
    if (previous === 'operand' && isRelationalOperator(token)) return 'incomplete';
    if (token.value === 'typeof' || token.value === 'void') return 'incomplete';
  }
  if (token.type === 'punctuator') {
    // Both prefix negation and postfix non-null assertions preserve the state.
    if (token.value === '!') return previous;
    if (!')]}'.includes(token.value)) return 'incomplete';
  }
  return 'operand';
}

function isBindingName(token: Token | undefined): boolean {
  return token?.type === 'identifier' || token?.type === 'string' || token?.type === 'template';
}

// Angular allows quoted and unquoted segments in a hyphenated name.
function bindingNameEnd(tokens: Token[], index: number): number {
  while (isPunctuation(tokens[index + 1], '-') && isBindingName(tokens[index + 2])) index += 2;
  return index;
}

// A structural directive has an optional first expression followed by named
// bindings. Both the separator and the colon after a binding name are optional.
// Split the expressions before inspecting pipes so one clause cannot change
// the meaning of a colon or function call in the next clause.
function directiveInputs(tokens: Token[]): Token[][] {
  const inputs: Token[][] = [];
  let start = 0;
  let depth = 0;
  let tail: DirectiveTail = 'incomplete';
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    depth += nestingChange(token);
    if (depth !== 0) continue;

    const separator = isPunctuation(token, ';') || isPunctuation(token, ',');
    // In "item as row" the keyword introduces an alias. In "item; as: value"
    // it names the directive input, just like any other binding key.
    const declaration: boolean = token.type === 'identifier' &&
      (token.value === 'let' || (token.value === 'as' && tail !== 'binding'));
    const binding = isBindingName(token) && (
      tail === 'binding' || tail === 'pipe' || (index === start && declaration) ||
      (tail === 'operand' && token.type !== 'template' && !isRelationalOperator(token))
    );
    if (!separator && !binding) {
      tail = directiveTail(tokens, index, tail);
      continue;
    }

    if (index > start) inputs.push(tokens.slice(start, index));
    if (declaration) {
      index = bindingNameEnd(tokens, index + 1);
      if (isPunctuation(tokens[index + 1], '=')) index = bindingNameEnd(tokens, index + 2);
    } else if (!separator) {
      index = bindingNameEnd(tokens, index);
      if (isPunctuation(tokens[index + 1], ':')) index++;
    }
    tail = declaration || separator ? 'binding' : 'incomplete';
    start = index + 1;
  }
  if (start < tokens.length) inputs.push(tokens.slice(start));
  return inputs;
}

function bindingInputs(tokens: Token[], kind: AngularExpression['kind']): Token[][] {
  if (kind === 'microsyntax') return directiveInputs(tokens);
  if (kind === 'for') {
    // The entire "item of expression" declaration may be parenthesized.
    let item = 0;
    while (isPunctuation(tokens[item], '(')) item++;
    const keyword = tokens[item + 1];
    if (keyword?.type === 'identifier' && keyword.value === 'of') {
      // Remove just "item of". A trailing comment may have consumed a
      // closing parenthesis, so the last token can belong to the iterable.
      return [tokens.slice(0, item).concat(tokens.slice(item + 2))];
    }
  }
  return [tokens];
}

function isPipeLiteral(tokens: Token[], index: number): boolean {
  let left = index - 1;
  let right = index + 1;
  while (true) {
    while (isPunctuation(tokens[right], '!')) right++;
    if (!isPunctuation(tokens[left], '(') || !isPunctuation(tokens[right], ')')) break;
    left--;
    right++;
  }
  if (!isPunctuation(tokens[right], '|') || tokens[right + 1]?.type !== 'identifier' ||
      tokens[right + 1].value !== 'translate') return false;

  // Reject suffixes of expressions like prefix + '.TITLE' | translate.
  const before = tokens[left];
  if (!before || before.type === 'template-open') return true;
  if (before.type !== 'punctuator') return false;
  if (before.value === '?') return !isPunctuation(tokens[left - 1], '?');
  if (before.value === ':') return !isPipeArgument(tokens, left);
  return before.value === '...' || '([{;,'.includes(before.value);
}

function collectTemplate(template: string, servicePath: string[], keys: string[]): void {
  for (const { text, kind } of extractAngularExpressions(template)) {
    for (const tokens of bindingInputs(tokenizeExpression(text), kind)) {
      for (const [index, token] of tokens.entries()) {
        const key = literalKey(token);
        if (key && isPipeLiteral(tokens, index)) {
          keys.push(key);
        } else if (token.type === 'identifier' && token.value === servicePath[0]) {
          const argument = serviceArgument(tokens, index, servicePath);
          if (argument !== undefined) collectArgument(tokens, argument, keys);
        }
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
        const name = expression.name;
        if (name.text !== servicePath[index] &&
            !(ts.isPrivateIdentifier(name) && name.text.slice(1) === servicePath[index])) return false;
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
    if (ts.isStringLiteralLike(value) && !value.isUnterminated && value.text) keys.push(value.text);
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
      if (ts.isStringLiteralLike(value) && !value.isUnterminated) collectTemplate(value.text, servicePath, keys);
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

  // Skip templateUrl-only components. Let TypeScript decode escapes that
  // may spell a service identifier or a quoted template property.
  if (!source.includes(servicePath[0]) && !source.includes('\\') && !/\btemplate\b/.test(source)) return keys;
  collectSource(fileName, source, servicePath, keys);
  return keys;
}
