import { regexPrefixes, skipRegularExpression } from './tokenizer.js';
// Generated from Angular's WHATWG named-entity table, including its ngsp extension.
import namedEntities from './htmlEntities.json' with { type: 'json' };

export interface AngularExpression {
  text: string;
  kind: 'binding' | 'microsyntax' | 'for';
}

function findHtmlTagEnd(source: string, start: number): number {
  let quote: string | null = null;

  for (let index = start; index < source.length; index++) {
    const character = source[index];

    if (quote) {
      // Backslashes are literal in HTML attributes.
      if (character === quote) quote = null;
    } else if (character === "'" || character === '"') {
      quote = character;
    } else if (character === '>') {
      return index;
    }
  }

  return source.length - 1;
}

function extractExpressionsFromTag(tag: string): AngularExpression[] {
  const expressions: AngularExpression[] = [];
  let index = 1;

  if (tag[index] === '/') return expressions;
  while (index < tag.length && !/[\s/>]/.test(tag[index])) index++;

  while (index < tag.length) {
    while (index < tag.length && /[\s/]/.test(tag[index])) index++;
    if (index >= tag.length || tag[index] === '>') break;

    const nameStart = index;
    while (index < tag.length && !/[\s=/>]/.test(tag[index])) index++;
    const name = tag.slice(nameStart, index);
    if (!name) {
      index++;
      continue;
    }

    while (index < tag.length && /\s/.test(tag[index])) index++;
    if (tag[index] !== '=') continue;
    index++;
    while (index < tag.length && /\s/.test(tag[index])) index++;

    let value: string;
    if (tag[index] === '"' || tag[index] === "'") {
      const quote = tag[index++];
      const valueStart = index;
      while (index < tag.length && tag[index] !== quote) index++;
      value = tag.slice(valueStart, index);
      if (tag[index] === quote) index++;
    } else {
      const valueStart = index;
      while (index < tag.length && !/[\s>]/.test(tag[index])) index++;
      value = tag.slice(valueStart, index);
    }

    const isAngularBinding = /^(?:\[\([^)]*\)\]|\[[^\]]+\]|\([^)]*\)|\*[\w-]+|bind-[\w-]+|on-[\w-]+)$/.test(name);
    if (isAngularBinding) {
      expressions.push({ text: value, kind: name.startsWith('*') ? 'microsyntax' : 'binding' });
    } else {
      collectInterpolations(value, expressions);
    }
  }

  return expressions;
}

const entityPattern = /&(#(?:[xX][\da-fA-F]+|\d+)|[A-Za-z][A-Za-z0-9]+);/g;
const entityTable: Record<string, string> = namedEntities;

function decodeEntity(entity: string, reference: string): string {
  if (reference[0] !== '#') return Object.hasOwn(entityTable, reference) ? entityTable[reference] : entity;

  const hex = reference[1] === 'x' || reference[1] === 'X';
  const codePoint = parseInt(reference.slice(hex ? 2 : 1), hex ? 16 : 10);
  return codePoint > 0x10ffff ? entity : String.fromCodePoint(codePoint);
}

// Read encoded quotes while tracking string boundaries, but retain offsets
// in the original HTML so an entity's semicolon never terminates an @let.
const entityAt = new RegExp(entityPattern.source, 'y');

function expressionEnd(source: string, start: number, delimiter: '}}' | ')' | ';'): number {
  let depth = 0;
  let quote = '';
  let escaped = false;
  let canStartRegex = true;
  let inParameterComment = false;
  for (let index = start; index < source.length; index++) {
    let character = source[index];
    if (character === '&') {
      entityAt.lastIndex = index;
      const entity = entityAt.exec(source);
      if (entity) {
        character = decodeEntity(entity[0], entity[1]);
        index = entityAt.lastIndex - 1;
      }
    }

    if (quote) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === quote) quote = '';
    } else if (character === "'" || character === '"' || character === '`') {
      quote = character;
      canStartRegex = false;
    } else if (delimiter === ')' && character === ';') {
      // Each block parameter has its own parenthesis depth. A comment
      // ending in an unmatched '(' must not swallow the next parameter.
      return index;
    } else if (depth === 0 && character === delimiter[0] && source.startsWith(delimiter, index)) {
      return index;
    } else if (inParameterComment) {
      // Angular still balances parentheses and quoted text in a block
      // parameter comment. Slashes and brackets are ordinary text here.
      if (character === '(') depth++;
      if (character === ')') depth--;
      if (character === '\\') index++;
    } else if (source.startsWith('//', index)) {
      // Angular splits block parameters before it strips comments.
      if (delimiter === ')') {
        index++;
        inParameterComment = true;
        continue;
      }
      // Angular comments run to the expression delimiter, even across newlines.
      const end = source.indexOf(delimiter, index + 2);
      return end === -1 ? source.length : end;
    } else if (source.startsWith('/*', index)) {
      const end = source.indexOf('*/', index + 2);
      if (end === -1) return source.length;
      index = end + 1;
    } else if (source.startsWith('...', index)) {
      index += 2;
      canStartRegex = true;
    } else if (character === '/' && canStartRegex) {
      index = skipRegularExpression(source, index) - 1;
      canStartRegex = false;
    } else if (!/\s/.test(character)) {
      if (character === '(' || character === '[' || character === '{') depth++;
      if (character === ')' || character === ']' || character === '}') depth = Math.max(0, depth - 1);
      // A postfix non-null assertion leaves the preceding operand intact.
      if (character !== '!') canStartRegex = regexPrefixes.has(character);
    }
  }
  return source.length;
}

function collectInterpolations(value: string, expressions: AngularExpression[]): void {
  let index = value.indexOf('{{');
  while (index !== -1) {
    const end = expressionEnd(value, index + 2, '}}');
    if (end === value.length) break;
    expressions.push({ text: value.slice(index + 2, end), kind: 'binding' });
    index = value.indexOf('{{', end + 2);
  }
}

export function extractAngularExpressions(source: string): AngularExpression[] {
  const expressions: AngularExpression[] = [];
  const block = /@(?:(?:if|for|switch|case|else(?:\s+if)?|empty|default|defer|placeholder|loading|error)\s*[({]|let\s+[\w$]+\s*=)/y;
  let index = 0;
  while (index < source.length) {
    if (source.startsWith('<!--', index)) {
      const end = source.indexOf('-->', index + 4);
      if (end === -1) break;
      index = end + 3;
    } else if (source[index] === '<' && /[A-Za-z/!]/.test(source[index + 1] ?? '')) {
      const end = findHtmlTagEnd(source, index);
      if (source[index + 1] !== '!' && source[index + 1] !== '/') {
        for (const expression of extractExpressionsFromTag(source.slice(index, end + 1))) {
          expressions.push(expression);
        }
      }
      index = end + 1;
    } else if (source.startsWith('{{', index)) {
      const end = expressionEnd(source, index + 2, '}}');
      if (end === source.length) break;
      expressions.push({ text: source.slice(index + 2, end), kind: 'binding' });
      index = end + 2;
    } else if (source[index] === '@') {
      block.lastIndex = index;
      if (!block.test(source)) {
        index++;
        continue;
      }
      let start = block.lastIndex;
      if (source[start - 1] === '{') {
        index = start;
        continue;
      }
      const delimiter = source[start - 1] === '=' ? ';' : ')';
      let kind: AngularExpression['kind'] = source.startsWith('@for', index) ? 'for' : 'binding';
      const deferred = source.startsWith('@defer', index);
      let end: number;
      do {
        end = expressionEnd(source, start, delimiter);
        if (end < source.length || delimiter === ';') {
          let text = source.slice(start, end);
          if (deferred) text = text.replace(/^\s*(?:(?:prefetch|hydrate)\s+)?when\s+/, '');
          expressions.push({ text, kind });
        }
        start = end + 1;
        kind = 'binding';
      } while (delimiter === ')' && source[end] === ';');
      index = end + 1;
      if (delimiter === ')') {
        // In @if (ok) {{{ ... }}} the first brace opens the block.
        while (index < source.length && /\s/.test(source[index])) index++;
        if (source[index] === '{') index++;
      }
    } else {
      index++;
    }
  }

  for (const expression of expressions) {
    expression.text = expression.text.replace(/\r\n?/g, '\n').replace(entityPattern, decodeEntity);
  }
  return expressions;
}
