import { NumberParsingError } from '../errors';
import ByteStream from '../parser/ByteStream';
import CharCodes from '../syntax/CharCodes';
import { Keywords } from '../syntax/Keywords';
import { IsDigit, IsNumeric } from '../syntax/Numeric';
import { IsWhitespace } from '../syntax/Whitespace';
import { charFromCode } from '../../utils';

const { Newline, CarriageReturn } = CharCodes;

// TODO: Throw error if eof is reached before finishing object parse...
class BaseParser {
  protected readonly bytes: ByteStream;
  protected readonly capNumbers: boolean;

  constructor(bytes: ByteStream, capNumbers = false) {
    this.bytes = bytes;
    this.capNumbers = capNumbers;
  }

  protected parseRawInt(): number {
    let value = '';

    while (!this.bytes.done()) {
      const byte = this.bytes.peek();
      if (!IsDigit[byte]) break;
      value += charFromCode(this.bytes.next());
    }

    const numberValue = Number(value);

    if (!value || !isFinite(numberValue)) {
      throw new NumberParsingError(this.bytes.position(), value);
    }

    return numberValue;
  }

  // TODO: Maybe handle exponential format?
  // TODO: Compare performance of string concatenation to charFromCode(...bytes)
  protected parseRawNumber(): number {
    let value = '';

    // Parse integer-part, the leading (+ | - | . | 0-9)
    while (!this.bytes.done()) {
      const byte = this.bytes.peek();
      if (!IsNumeric[byte]) break;
      value += charFromCode(this.bytes.next());
      if (byte === CharCodes.Period) break;
    }

    // Parse decimal-part, the trailing (0-9)
    while (!this.bytes.done()) {
      const byte = this.bytes.peek();
      if (!IsDigit[byte]) break;
      value += charFromCode(this.bytes.next());
    }

    const numberValue = Number(value);

    if (!value || !isFinite(numberValue)) {
      throw new NumberParsingError(this.bytes.position(), value);
    }

    if (numberValue > Number.MAX_SAFE_INTEGER) {
      if (this.capNumbers) {
        const msg = `Parsed number that is too large for some PDF readers: ${value}, using Number.MAX_SAFE_INTEGER instead.`;
        console.warn(msg);
        return Number.MAX_SAFE_INTEGER;
      } else {
        const msg = `Parsed number that is too large for some PDF readers: ${value}, not capping.`;
        console.warn(msg);
      }
    }

    return numberValue;
  }

  protected skipWhitespace(): void {
    while (!this.bytes.done() && IsWhitespace[this.bytes.peek()]) {
      this.bytes.next();
    }
  }

  protected skipLine(): void {
    while (!this.bytes.done()) {
      const byte = this.bytes.peek();
      if (byte === Newline || byte === CarriageReturn) return;
      this.bytes.next();
    }
  }

  protected skipComment(): boolean {
    if (this.bytes.peek() !== CharCodes.Percent) return false;
    while (!this.bytes.done()) {
      const byte = this.bytes.peek();
      if (byte === Newline || byte === CarriageReturn) return true;
      this.bytes.next();
    }
    return true;
  }

  /**
   * Like skipComment, but stops before an indirect object header that shares
   * the comment line (e.g. "%%ULC:1.01.01 1 0 obj"). Only for top-level
   * structural scanning — not while parsing object values, where a comment
   * that merely mentions "N G obj" must still run to EOL.
   */
  protected skipCommentStoppingAtInlineObjectHeader(): boolean {
    if (this.bytes.peek() !== CharCodes.Percent) return false;
    while (!this.bytes.done()) {
      const byte = this.bytes.peek();
      if (byte === Newline || byte === CarriageReturn) return true;
      if (IsDigit[byte] && this.looksLikeInlineIndirectObjectHeader()) {
        return true;
      }
      this.bytes.next();
    }
    return true;
  }

  /**
   * Non-mutating peek for `N G obj` on the current line only (Space/Tab
   * between tokens). After `obj`, accepts EOL/EOF or `<` (dict/hex body).
   */
  private looksLikeInlineIndirectObjectHeader(): boolean {
    const { Space, Tab, LessThan } = CharCodes;
    const isSameLineWs = (b: number | undefined) => b === Space || b === Tab;

    let i = this.bytes.offset();

    if (!IsDigit[this.bytes.peekAt(i)]) return false;
    while (IsDigit[this.bytes.peekAt(i)]) i += 1;
    while (isSameLineWs(this.bytes.peekAt(i))) i += 1;

    if (!IsDigit[this.bytes.peekAt(i)]) return false;
    while (IsDigit[this.bytes.peekAt(i)]) i += 1;
    while (isSameLineWs(this.bytes.peekAt(i))) i += 1;

    const obj = Keywords.obj;
    for (let k = 0; k < obj.length; k += 1) {
      if (this.bytes.peekAt(i + k) !== obj[k]) return false;
    }
    i += obj.length;

    while (isSameLineWs(this.bytes.peekAt(i))) i += 1;

    const next = this.bytes.peekAt(i);
    if (next === undefined) return true;
    return next === Newline || next === CarriageReturn || next === LessThan;
  }

  protected skipWhitespaceAndComments(): void {
    this.skipWhitespace();
    while (this.skipComment()) this.skipWhitespace();
  }

  /** Top-level only: see skipCommentStoppingAtInlineObjectHeader. */
  protected skipWhitespaceAndCommentsAtObjectBoundary(): void {
    this.skipWhitespace();
    while (this.skipCommentStoppingAtInlineObjectHeader()) {
      this.skipWhitespace();
    }
  }

  protected matchKeyword(keyword: number[]): boolean {
    const initialOffset = this.bytes.offset();
    for (let idx = 0, len = keyword.length; idx < len; idx++) {
      if (this.bytes.done() || this.bytes.next() !== keyword[idx]) {
        this.bytes.moveTo(initialOffset);
        return false;
      }
    }
    return true;
  }
}

export default BaseParser;
