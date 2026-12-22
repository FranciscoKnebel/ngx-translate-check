// Generated from Angular's WHATWG named-entity table, including its ngsp extension.
import namedEntities from './htmlEntities.json' with { type: 'json' };

function findHtmlTagEnd(source: string, start: number): number {
  let quote: string | null = null;

  for (let index = start; index < source.length; index++) {
    const character = source[index];

    if (quote) {
      if (character === '\\') {
        index++;
      } else if (character === quote) {
        quote = null;
      }
    } else if (character === "'" || character === '"') {
      quote = character;
    } else if (character === '>') {
      return index;
    }
  }

  return source.length - 1;
}

function extractExpressionsFromTag(tag: string): string[] {
  const expressions: string[] = [];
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
      while (index < tag.length && tag[index] !== quote) {
        if (tag[index] === '\\') index++;
        index++;
      }
      value = tag.slice(valueStart, index);
      if (tag[index] === quote) index++;
    } else {
      const valueStart = index;
      while (index < tag.length && !/[\s>]/.test(tag[index])) index++;
      value = tag.slice(valueStart, index);
    }

    const isAngularBinding = /^(?:\[\([^)]*\)\]|\[[^\]]+\]|\([^)]*\)|\*[\w-]+|bind-[\w-]+|on-[\w-]+)$/.test(name);
    if (isAngularBinding) {
      expressions.push(value);
    } else {
      collectInterpolations(value, expressions);
    }
  }

  return expressions;
}

function decodeHtmlEntities(source: string): string {
  const entityTable: Record<string, string> = namedEntities;
  return source.replace(/&(#(?:[xX][\da-fA-F]+|\d+)|[A-Za-z][A-Za-z0-9]+);/g, (entity, reference: string) => {
    if (reference[0] !== '#') return Object.hasOwn(entityTable, reference)
      ? entityTable[reference]
      : entity;

    const isHexadecimal = reference[1] === 'x' || reference[1] === 'X';
    const codePoint = parseInt(reference.slice(isHexadecimal ? 2 : 1), isHexadecimal ? 16 : 10);
    if (codePoint > 0x10ffff) return entity;
    return String.fromCodePoint(codePoint);
  });
}

// An Angular expression may contain its own delimiter in a string, a comment
// or a nested expression. Return the position of the outer delimiter.
function expressionEnd(source: string, start: number, delimiter: '}}' | ')' | ';'): number {
  let depth = 0;
  for (let index = start; index < source.length; index++) {
    const character = source[index];
    if (depth === 0 && source.startsWith(delimiter, index)) return index;

    if (character === "'" || character === '"' || character === '`') {
      while (++index < source.length && source[index] !== character) {
        if (source[index] === '\\') index++;
      }
    } else if (source.startsWith('//', index)) {
      while (index < source.length && source[index] !== '\n' && source[index] !== '\r') index++;
    } else if (source.startsWith('/*', index)) {
      const end = source.indexOf('*/', index + 2);
      if (end === -1) return source.length;
      index = end + 1;
    } else if (character === '(' || character === '[' || character === '{') {
      depth++;
    } else if (character === ')' || character === ']' || character === '}') {
      depth = Math.max(0, depth - 1);
    }
  }
  return source.length;
}

function collectInterpolations(value: string, expressions: string[]): void {
  let index = value.indexOf('{{');
  while (index !== -1) {
    const end = expressionEnd(value, index + 2, '}}');
    if (end === value.length) break;
    expressions.push(value.slice(index + 2, end));
    index = value.indexOf('{{', end + 2);
  }
}

export function extractAngularExpressions(source: string): string[] {
  const expressions: string[] = [];
  const block = /@(?:(?:if|for|switch|case|else\s+if)\s*\(|let\s+[\w$]+\s*=\s*)/y;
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
      expressions.push(source.slice(index + 2, end));
      index = end + 2;
    } else if (source[index] === '@') {
      block.lastIndex = index;
      if (!block.test(source)) {
        index++;
        continue;
      }
      const start = block.lastIndex;
      const delimiter = source.startsWith('@let', index) ? ';' : ')';
      const end = expressionEnd(source, start, delimiter);
      if (end < source.length || delimiter === ';') expressions.push(source.slice(start, end));
      index = end + 1;
    } else {
      index++;
    }
  }

  return expressions.map(expression => decodeHtmlEntities(expression.replace(/\r\n?/g, '\n')));
}
