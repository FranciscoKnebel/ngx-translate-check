export interface Token {
  type: 'identifier' | 'punctuator' | 'string' | 'regular-expression' | 'template' | 'template-open' | 'template-close';
  value: string;
}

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

export function tokenizeCode(source: string, stringEscapeMode: 'javascript' | 'angular' = 'javascript'): Token[] {
  const tokens: Token[] = [];

  function isIdentifierStart(character: string | undefined): boolean {
    return character !== undefined && /[A-Za-z_$]/.test(character);
  }

  function decodeStringValue(value: string, isTemplateLiteral = false, isAngularExpression = false): string {
    if (isTemplateLiteral) value = value.replace(/\r\n?/g, '\n');
    if (!value.includes('\\')) return value;
    let decoded = '';

    for (let index = 0; index < value.length; index++) {
      const character = value[index];
      if (character !== '\\' || index + 1 >= value.length) {
        decoded += character;
        continue;
      }

      const escaped = value[++index];
      if (isAngularExpression) {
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
        continue;
      }

      switch (escaped) {
        case 'b': decoded += '\b'; break;
        case 'f': decoded += '\f'; break;
        case 'n': decoded += '\n'; break;
        case 'r': decoded += '\r'; break;
        case 't': decoded += '\t'; break;
        case 'v': decoded += '\v'; break;
        case '\n': break;
        case '\r':
          if (value[index + 1] === '\n') index++;
          break;
        case '\u2028':
        case '\u2029': break;
        case 'x': {
          const hex = value.slice(index + 1, index + 3);
          if (/^[\da-fA-F]{2}$/.test(hex)) {
            decoded += String.fromCharCode(parseInt(hex, 16));
            index += 2;
          } else {
            decoded += escaped;
          }
          break;
        }
        case 'u': {
          if (value[index + 1] === '{') {
            const braceEnd = value.indexOf('}', index + 2);
            const hex = braceEnd === -1 ? '' : value.slice(index + 2, braceEnd);
            const codePoint = /^[\da-fA-F]{1,6}$/.test(hex) ? parseInt(hex, 16) : -1;
            if (codePoint >= 0 && codePoint <= 0x10ffff) {
              decoded += String.fromCodePoint(codePoint);
              index = braceEnd;
            } else {
              decoded += escaped;
            }
          } else {
            const hex = value.slice(index + 1, index + 5);
            if (/^[\da-fA-F]{4}$/.test(hex)) {
              decoded += String.fromCharCode(parseInt(hex, 16));
              index += 4;
            } else {
              decoded += escaped;
            }
          }
          break;
        }
        default: {
          if (escaped >= '0' && escaped <= '7') {
            // Legacy octal escape from non-strict JavaScript: \0 through \377,
            // consuming the longest prefix of up to three octal digits that
            // stays within a single character code.
            let digits = escaped;
            while (digits.length < 3 && /^[0-7]$/.test(value[index + 1] || '')) {
              digits += value[++index];
            }

            let charCode = parseInt(digits, 8);
            while (charCode > 255 && digits.length > 1) {
              index--;
              digits = digits.slice(0, -1);
              charCode = parseInt(digits, 8);
            }

            decoded += String.fromCharCode(charCode);
            break;
          }

          decoded += escaped;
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

    if (
      previous.type === 'identifier' &&
      ['return', 'throw', 'case', 'delete', 'void', 'typeof', 'instanceof', 'in', 'of', 'yield', 'await', 'else', 'do'].includes(previous.value)
    ) {
      return true;
    }

    if (previous.type === 'punctuator' && previous.value === ')') {
      let parenthesisDepth = 0;

      for (let index = previousIndex; index >= 0; index--) {
        if (tokens[index].type === 'punctuator' && tokens[index].value === ')') parenthesisDepth++;
        if (tokens[index].type === 'punctuator' && tokens[index].value === '(') parenthesisDepth--;

        if (parenthesisDepth === 0) {
          const condition = tokens[index - 1];
          return condition && condition.type === 'identifier' &&
            ['if', 'while', 'for', 'with', 'switch', 'catch'].includes(condition.value);
        }
      }
    }

    return previous.type === 'punctuator' &&
      regexPrefixes.has(previous.value);
  }

  function readQuotedString(index: number, quote: string): number {
    const start = index + 1;
    index++;

    while (index < source.length) {
      const character = source[index];

      if (character === '\\') {
        index += source[index + 1] === '\r' && source[index + 2] === '\n' ? 3 : 2;
      } else if (character === quote) {
        tokens.push({ type: 'string', value: decodeStringValue(source.slice(start, index), false, stringEscapeMode === 'angular') });
        return index + 1;
      } else if ((character === '\n' || character === '\r') && stringEscapeMode !== 'angular') {
        return index;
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
          tokens.push({ type: 'string', value: decodeStringValue(source.slice(contentStart, index), true, stringEscapeMode === 'angular') });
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
      } else if (character === '/' && nextCharacter === '/') {
        if (stringEscapeMode === 'angular') return source.length;
        index += 2;
        while (index < source.length && source[index] !== '\n' && source[index] !== '\r') index++;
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
