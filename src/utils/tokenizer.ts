export interface Token {
  type: 'identifier' | 'punctuator' | 'number' | 'string' | 'regular-expression' | 'template' | 'template-open' | 'template-close';
  value: string;
}

// Keep separators, fractional parts and exponents inside the number so they
// cannot be mistaken for the next structural directive binding.
const numberAt = /(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?/y;

function isIdentifierPart(character: string | undefined): boolean {
  return character !== undefined && /[\w$]/.test(character);
}

export function skipRegularExpression(source: string, index: number): number {
  let inCharacterClass = false;
  index++;

  while (index < source.length) {
    const character = source[index];

    if (character === '\\') {
      index += 2;
    } else if (character === '\n' || character === '\r') {
      return index;
    } else if (character === '[') {
      inCharacterClass = true;
      index++;
    } else if (character === ']') {
      inCharacterClass = false;
      index++;
    } else if (character === '/' && !inCharacterClass) {
      index++;
      while (index < source.length && isIdentifierPart(source[index])) index++;
      return index;
    } else {
      index++;
    }
  }

  return index;
}

export const regexPrefixes = new Set('({[,;=!:?&|+-*%^~<>/');

export function tokenizeExpression(source: string): Token[] {
  const tokens: Token[] = [];

  function isIdentifierStart(character: string | undefined): boolean {
    return character !== undefined && /[A-Za-z_$]/.test(character);
  }

  function decodeStringValue(value: string): string {
    if (!value.includes('\\')) return value;
    let decoded = '';

    for (let index = 0; index < value.length; index++) {
      const character = value[index];
      if (character !== '\\' || index + 1 >= value.length) {
        decoded += character;
        continue;
      }

      const escaped = value[++index];
      if (escaped === 'u') {
        const hex = value.slice(index + 1, index + 5);
        if (/^[\da-fA-F]{4}$/.test(hex)) {
          decoded += String.fromCharCode(parseInt(hex, 16));
          index += 4;
        } else {
          decoded += escaped;
        }
      } else {
        switch (escaped) {
          case 'n': decoded += '\n'; break;
          case 'f': decoded += '\f'; break;
          case 'r': decoded += '\r'; break;
          case 't': decoded += '\t'; break;
          case 'v': decoded += '\v'; break;
          default: decoded += escaped;
        }
      }
    }

    return decoded;
  }

  function canStartRegularExpression(): boolean {
    let previousIndex = tokens.length - 1;
    while (tokens[previousIndex]?.type === 'punctuator' && tokens[previousIndex].value === '!') previousIndex--;
    const previous = tokens[previousIndex];
    if (!previous || previous.type === 'template-open') return true;

    if (previous.type === 'identifier') {
      const before = tokens[previousIndex - 1];
      if (before?.type === 'punctuator' && before.value === '.') return false;
      return ['void', 'typeof', 'instanceof', 'in', 'of'].includes(previous.value);
    }

    return previous.type === 'punctuator' &&
      (previous.value === '...' || regexPrefixes.has(previous.value));
  }

  function readQuotedString(index: number, quote: string): number {
    const start = index + 1;
    index++;

    while (index < source.length) {
      const character = source[index];

      if (character === '\\') {
        index += source[index + 1] === '\r' && source[index + 2] === '\n' ? 3 : 2;
      } else if (character === quote) {
        tokens.push({ type: 'string', value: decodeStringValue(source.slice(start, index)) });
        return index + 1;
      } else {
        index++;
      }
    }

    return index;
  }

  function readTemplate(index: number): number {
    let contentStart = index + 1;
    let hasInterpolation = false;
    index++;

    while (index < source.length) {
      const character = source[index];

      if (character === '\\') {
        index += 2;
      } else if (character === '`') {
        if (!hasInterpolation) {
          // A tagged template belongs to its tag. Only single and double
          // quotes can delimit a structural directive binding name.
          tokens.push({ type: 'template', value: decodeStringValue(source.slice(contentStart, index)) });
        }
        return index + 1;
      } else if (character === '$' && source[index + 1] === '{') {
        if (!hasInterpolation) tokens.push({ type: 'template', value: '' });
        hasInterpolation = true;
        tokens.push({ type: 'template-open', value: '' });
        index = readCode(index + 2, true);
        tokens.push({ type: 'template-close', value: '' });
        contentStart = index;
      } else {
        index++;
      }
    }

    if (!hasInterpolation) tokens.push({ type: 'template', value: '' });
    return index;
  }

  function readCode(index: number, inTemplateExpression: boolean): number {
    let nestedBraceDepth = 0;

    while (index < source.length) {
      const character = source[index];
      const nextCharacter = source[index + 1];

      if (inTemplateExpression && character === '}' && nestedBraceDepth === 0) {
        return index + 1;
      }

      if (/\s/.test(character)) {
        index++;
      } else if (source.startsWith('...', index)) {
        tokens.push({ type: 'punctuator', value: '...' });
        index += 3;
      } else if (/\d/.test(character) || (character === '.' && /\d/.test(nextCharacter))) {
        numberAt.lastIndex = index;
        const value = numberAt.exec(source)![0];
        tokens.push({ type: 'number', value });
        index = numberAt.lastIndex;
      } else if (character === '/' && nextCharacter === '/') {
        return source.length;
      } else if (source.startsWith('<!--', index)) {
        index += 4;
        while (index < source.length && !source.startsWith('-->', index)) index++;
        index = Math.min(index + 3, source.length);
      } else if (character === '/' && nextCharacter === '*') {
        index += 2;
        while (index < source.length && !(source[index] === '*' && source[index + 1] === '/')) index++;
        index = Math.min(index + 2, source.length);
      } else if (character === "'" || character === '"') {
        index = readQuotedString(index, character);
      } else if (character === '`') {
        index = readTemplate(index);
      } else if (character === '/' && canStartRegularExpression()) {
        tokens.push({ type: 'regular-expression', value: '' });
        index = skipRegularExpression(source, index);
      } else if (isIdentifierStart(character)) {
        const start = index;
        index++;
        while (index < source.length && isIdentifierPart(source[index])) index++;
        tokens.push({ type: 'identifier', value: source.slice(start, index) });
      } else {
        if (character === '{') nestedBraceDepth++;
        if (character === '}' && nestedBraceDepth > 0) nestedBraceDepth--;
        tokens.push({ type: 'punctuator', value: character });
        index++;
      }
    }

    return index;
  }

  readCode(0, false);
  return tokens;
}
