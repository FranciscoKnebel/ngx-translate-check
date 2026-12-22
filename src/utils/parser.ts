import { readFileSync } from 'node:fs';

import { extractAngularExpressions } from './angular.js';
import { tokenizeCode, type Token } from './tokenizer.js';

const serviceMethods = new Set(['instant', 'get', 'stream', 'getStreamOnTranslationChange']);

function isPunctuation(token: Token | undefined, value: string): boolean {
  return token?.type === 'punctuator' && token.value === value;
}

// Delimiters inside string literal types are not punctuation.
function afterGroup(tokens: Token[], start: number, open: string, close: string): number {
  if (!isPunctuation(tokens[start], open)) return start;
  let depth = 0;
  for (let index = start; index < tokens.length; index++) {
    if (isPunctuation(tokens[index], open)) depth++;
    // The arrow in a function type does not close a type argument list.
    if (!isPunctuation(tokens[index], close)) continue;
    if (close === '>' && isPunctuation(tokens[index - 1], '=')) continue;
    if (--depth === 0) return index + 1;
  }
  return tokens.length;
}

function afterTemplateType(tokens: Token[], start: number): number {
  // The tokenizer emits one pair of boundaries per substitution, including
  // substitutions inside a nested template type.
  let depth = 0;
  let index = start + 1;
  while (index < tokens.length && (depth > 0 || tokens[index].type === 'template-open')) {
    if (tokens[index].type === 'template-open') depth++;
    if (tokens[index].type === 'template-close') depth--;
    index++;
  }
  return index;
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
  index = afterGroup(tokens, index, '<', '>');
  if (isPunctuation(tokens[index], '(')) return index + 1;
}

// Read common type references without consuming a following runtime operator.
// For example, 'TITLE' as keyof typeof labels is static, 'PREFIX' as string + id is not.
function afterAssertions(tokens: Token[], index: number): number {
  while (isPunctuation(tokens[index], '!')) index++;
  while (tokens[index]?.type === 'identifier' && ['as', 'satisfies'].includes(tokens[index].value)) {
    // Multiline union and intersection types may start with a separator.
    if (isPunctuation(tokens[index + 1], '|') || isPunctuation(tokens[index + 1], '&')) index++;
    do {
      index++;
      while (tokens[index]?.type === 'identifier' &&
             ['readonly', 'keyof', 'typeof'].includes(tokens[index].value)) index++;
      if (isPunctuation(tokens[index], '(')) {
        index = afterGroup(tokens, index, '(', ')');
      } else if (isPunctuation(tokens[index], '[')) {
        index = afterGroup(tokens, index, '[', ']');
      } else if (isPunctuation(tokens[index], '{')) {
        index = afterGroup(tokens, index, '{', '}');
      } else if (tokens[index]?.type === 'template') {
        index = afterTemplateType(tokens, index);
      } else if (tokens[index]?.type === 'identifier' || tokens[index]?.type === 'string') {
        const imported = tokens[index].type === 'identifier' && tokens[index].value === 'import';
        index++;
        if (imported) index = afterGroup(tokens, index, '(', ')');
        while (isPunctuation(tokens[index], '.') && tokens[index + 1]?.type === 'identifier') index += 2;
        index = afterGroup(tokens, index, '<', '>');
      } else {
        return index;
      }
      while (isPunctuation(tokens[index], '[')) index = afterGroup(tokens, index, '[', ']');
    } while (isPunctuation(tokens[index], '|') || isPunctuation(tokens[index], '&'));
  }
  return index;
}

function endsArgument(tokens: Token[], index: number, closing: string, parentheses = 0): boolean {
  index = afterAssertions(tokens, index);
  while (parentheses-- > 0) {
    if (!isPunctuation(tokens[index], ')')) return false;
    index = afterAssertions(tokens, index + 1);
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
  const possibleGenerics: number[] = [];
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
    // Commas inside a type assertion separate type arguments, not array elements.
    if (depth === 0 && token.type === 'identifier' && (token.value === 'as' || token.value === 'satisfies')) {
      cursor = afterAssertions(tokens, cursor) - 1;
      continue;
    }
    if (token.type === 'template-open') depth++;
    if (token.type === 'template-close') depth--;
    if (token.type !== 'punctuator') continue;
    // A '<' can also be a comparison. Only discard candidate keys when a
    // matching '>' confirms a generic call like makeKey<A, 'B', C>().
    if (depth === 0) {
      if (token.value === '<' && tokens[cursor - 1].type === 'identifier') {
        possibleGenerics.push(elements.length);
      } else if (token.value === '?' || token.value === ':') {
        possibleGenerics.length = 0;
      } else if (token.value === '>' && !isPunctuation(tokens[cursor - 1], '=')) {
        const count = possibleGenerics.pop();
        if (count !== undefined && isPunctuation(tokens[cursor + 1], '(')) elements.length = count;
      }
    }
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
    // Only an iteration clause (item of expr or let item of expr) introduces a pipe input.
    return before.value === 'of' && tokens[left - 1]?.type === 'identifier' &&
      (left === 1 || (tokens[left - 2]?.type === 'identifier' && tokens[left - 2].value === 'let'));
  }
  if (before.type !== 'punctuator') return false;
  if (before.value === '?') return !isPunctuation(tokens[left - 1], '?');
  if (before.value === ':') return !isPipeArgument(tokens, left);
  return '([{;,'.includes(before.value);
}

function collectTemplate(template: string, servicePath: string[], keys: string[]): void {
  for (const expression of extractAngularExpressions(template)) {
    const tokens = tokenizeCode(expression, 'angular');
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

export function parseFile(fileName: string, translateServiceName = 'translateService'): string[] {
  const source = readFileSync(fileName, 'utf8');
  const servicePath = translateServiceName.trim().split(/\s*\.\s*/);
  const keys: string[] = [];
  if (/\.html?$/i.test(fileName)) {
    collectTemplate(source, servicePath, keys);
    return keys;
  }

  if (!source.includes('template') && !source.includes(servicePath[0])) return keys;
  const tokens = tokenizeCode(source);
  for (const [index, token] of tokens.entries()) {
    if (token.value === 'template' && (token.type === 'identifier' || token.type === 'string') &&
        (isPunctuation(tokens[index - 1], '{') || isPunctuation(tokens[index - 1], ',')) &&
        isPunctuation(tokens[index + 1], ':') &&
        tokens[index + 2]?.type === 'string') {
      collectTemplate(tokens[index + 2].value, servicePath, keys);
    } else if (token.type === 'identifier' && token.value === servicePath[0]) {
      const argument = serviceArgument(tokens, index, servicePath);
      if (argument !== undefined) collectArgument(tokens, argument, keys);
    }
  }
  return keys;
}
