import {
  PDFObjectParsingError,
  PDFStreamParsingError,
  Position,
  UnbalancedParenthesisError,
} from '../errors';
import PDFArray from '../objects/PDFArray';
import PDFBool from '../objects/PDFBool';
import PDFDict, { DictMap } from '../objects/PDFDict';
import PDFHexString from '../objects/PDFHexString';
import PDFName, { decodePdfNameEscapes } from '../objects/PDFName';
import PDFNull from '../objects/PDFNull';
import PDFNumber from '../objects/PDFNumber';
import PDFObject from '../objects/PDFObject';
import PDFRawStream from '../objects/PDFRawStream';
import PDFRef from '../objects/PDFRef';
import PDFStream from '../objects/PDFStream';
import PDFString from '../objects/PDFString';
import BaseParser from './BaseParser';
import ByteStream from './ByteStream';
import PDFContext from '../PDFContext';
import PDFCatalog from '../structures/PDFCatalog';
import PDFPageLeaf from '../structures/PDFPageLeaf';
import PDFPageTree from '../structures/PDFPageTree';
import CharCodes from '../syntax/CharCodes';
import { IsDelimiter } from '../syntax/Delimiters';
import { Keywords } from '../syntax/Keywords';
import { IsDigit, IsNumeric } from '../syntax/Numeric';
import { IsWhitespace } from '../syntax/Whitespace';
import { charFromCode } from '../../utils';
import { CipherTransformFactory } from '../crypto';

type StreamEOL = 'crlf' | 'lf';

// TODO: Throw error if eof is reached before finishing object parse...
class PDFObjectParser extends BaseParser {
  static forBytes = (
    bytes: Uint8Array,
    context: PDFContext,
    capNumbers?: boolean,
  ) => new PDFObjectParser(ByteStream.of(bytes), context, capNumbers);

  static forByteStream = (
    byteStream: ByteStream,
    context: PDFContext,
    capNumbers = false,
  ) => new PDFObjectParser(byteStream, context, capNumbers);

  protected readonly context: PDFContext;
  private readonly cryptoFactory?: CipherTransformFactory;

  constructor(
    byteStream: ByteStream,
    context: PDFContext,
    capNumbers = false,
    cryptoFactory?: CipherTransformFactory,
  ) {
    super(byteStream, capNumbers);
    this.context = context;
    this.cryptoFactory = cryptoFactory;
  }

  // TODO: Is it possible to reduce duplicate parsing for ref lookaheads?
  parseObject(ref?: PDFRef): PDFObject {
    this.skipWhitespaceAndComments();

    if (this.matchKeyword(Keywords.true)) return PDFBool.True;
    if (this.matchKeyword(Keywords.false)) return PDFBool.False;
    if (this.matchKeyword(Keywords.null)) return PDFNull;

    const byte = this.bytes.peek();

    if (
      byte === CharCodes.LessThan &&
      this.bytes.peekAhead(1) === CharCodes.LessThan
    ) {
      return this.parseDictOrStream(ref);
    }
    if (byte === CharCodes.LessThan) return this.parseHexString();
    if (byte === CharCodes.LeftParen) return this.parseString();
    if (byte === CharCodes.ForwardSlash) return this.parseName();
    if (byte === CharCodes.LeftSquareBracket) return this.parseArray();
    if (IsNumeric[byte]) return this.parseNumberOrRef();

    throw new PDFObjectParsingError(this.bytes.position(), byte);
  }

  protected parseNumberOrRef(): PDFNumber | PDFRef {
    const firstNum = this.parseRawNumber();
    this.skipWhitespaceAndComments();

    const lookaheadStart = this.bytes.offset();
    if (IsDigit[this.bytes.peek()]) {
      const secondNum = this.parseRawNumber();
      this.skipWhitespaceAndComments();
      if (this.bytes.peek() === CharCodes.R) {
        this.bytes.assertNext(CharCodes.R);
        return PDFRef.of(firstNum, secondNum);
      }
    }

    this.bytes.moveTo(lookaheadStart);
    return PDFNumber.of(firstNum);
  }

  protected parseHexString(): PDFHexString {
    let value = '';

    this.bytes.assertNext(CharCodes.LessThan);
    while (!this.bytes.done() && this.bytes.peek() !== CharCodes.GreaterThan) {
      value += charFromCode(this.bytes.next());
    }
    this.bytes.assertNext(CharCodes.GreaterThan);

    return PDFHexString.of(value);
  }

  protected parseString(): PDFString {
    let nestingLvl = 0;
    let isEscaped = false;
    let value = '';

    while (!this.bytes.done()) {
      const byte = this.bytes.next();
      value += charFromCode(byte);

      // Check for unescaped parenthesis
      if (!isEscaped) {
        if (byte === CharCodes.LeftParen) nestingLvl += 1;
        if (byte === CharCodes.RightParen) nestingLvl -= 1;
      }

      // Track whether current character is being escaped or not
      if (byte === CharCodes.BackSlash) {
        isEscaped = !isEscaped;
      } else if (isEscaped) {
        isEscaped = false;
      }

      // Once (if) the unescaped parenthesis balance out, return their contents
      if (nestingLvl === 0) {
        // Remove the outer parens so they aren't part of the contents
        return PDFString.of(value.substring(1, value.length - 1));
      }
    }

    throw new UnbalancedParenthesisError(this.bytes.position());
  }

  // TODO: Compare performance of string concatenation to charFromCode(...bytes)
  // TODO: Maybe preallocate small Uint8Array if can use charFromCode?
  protected parseName(): PDFName {
    this.bytes.assertNext(CharCodes.ForwardSlash);

    let name = '';
    while (!this.bytes.done()) {
      const byte = this.bytes.peek();
      if (IsWhitespace[byte] || IsDelimiter[byte]) break;
      name += charFromCode(byte);
      this.bytes.next();
    }

    return PDFName.of(decodePdfNameEscapes(name));
  }

  protected parseArray(): PDFArray {
    this.bytes.assertNext(CharCodes.LeftSquareBracket);
    this.skipWhitespaceAndComments();

    const pdfArray = PDFArray.withContext(this.context);
    while (this.bytes.peek() !== CharCodes.RightSquareBracket) {
      const element = this.parseObject();
      pdfArray.push(element);
      this.skipWhitespaceAndComments();
    }
    this.bytes.assertNext(CharCodes.RightSquareBracket);
    return pdfArray;
  }

  protected parseDict(): PDFDict {
    this.bytes.assertNext(CharCodes.LessThan);
    this.bytes.assertNext(CharCodes.LessThan);
    this.skipWhitespaceAndComments();

    const dict: DictMap = new Map();

    while (
      !this.bytes.done() &&
      this.bytes.peek() !== CharCodes.GreaterThan &&
      this.bytes.peekAhead(1) !== CharCodes.GreaterThan
    ) {
      const key = this.parseName();
      const value = this.parseObject();
      dict.set(key, value);
      this.skipWhitespaceAndComments();
    }

    this.skipWhitespaceAndComments();
    this.bytes.assertNext(CharCodes.GreaterThan);
    this.bytes.assertNext(CharCodes.GreaterThan);

    const Type = dict.get(PDFName.of('Type'));

    if (Type === PDFName.of('Catalog')) {
      return PDFCatalog.fromMapWithContext(dict, this.context);
    } else if (Type === PDFName.of('Pages')) {
      return PDFPageTree.fromMapWithContext(dict, this.context);
    } else if (Type === PDFName.of('Page')) {
      return PDFPageLeaf.fromMapWithContext(dict, this.context);
    } else {
      return PDFDict.fromMapWithContext(dict, this.context);
    }
  }

  protected parseDictOrStream(ref?: PDFRef): PDFDict | PDFStream {
    const startPos = this.bytes.position();

    const dict = this.parseDict();

    this.skipWhitespaceAndComments();

    const streamEOL = this.matchStreamOpening();
    if (!streamEOL) return dict;

    const start = this.bytes.offset();
    let end: number;

    const rawLength = dict.get(PDFName.of('Length'));
    // Follow indirect /Length when the integer is already in context.
    const Length = dict.lookupMaybe(PDFName.of('Length'), PDFNumber);
    if (Length) {
      end = start + Length.asNumber();
      this.bytes.moveTo(end);
      this.skipWhitespaceAndComments();
      if (!this.matchKeyword(Keywords.endstream)) {
        this.bytes.moveTo(start);
        end = this.findEndOfStreamFallback(startPos, streamEOL);
      }
    } else {
      end = this.findEndOfStreamFallback(startPos, streamEOL);
    }

    const stream = PDFRawStream.of(dict, this.bytes.slice(start, end));

    // Indirect /Length may still change or appear later in the file.
    if (rawLength instanceof PDFRef && ref) {
      this.rememberIndirectStreamLength(ref, stream, start, rawLength);
    }

    return stream;
  }

  protected decodeStreamContents(
    start: number,
    end: number,
    ref: PDFRef,
    dict: PDFDict,
  ): Uint8Array {
    const contents = this.bytes.slice(start, end);
    if (!this.shouldDecrypt(dict, ref)) return contents;
    return this.cryptoFactory!.createCipherTransform(
      ref.objectNumber,
      ref.generationNumber,
    ).decryptBytes(contents);
  }

  protected shouldDecrypt(dict: PDFDict, ref?: PDFRef): boolean {
    if (!this.cryptoFactory || !ref) return false;
    // ISO 32000-1 §7.5.8.2: cross-reference streams are not encrypted.
    return dict.lookup(PDFName.of('Type')) !== PDFName.of('XRef');
  }

  protected decryptParsedObject(object: PDFObject, ref?: PDFRef): PDFObject {
    if (!this.cryptoFactory || !ref) return object;
    return this.decryptObject(
      object,
      ref,
      this.cryptoFactory.createCipherTransform(
        ref.objectNumber,
        ref.generationNumber,
      ),
    );
  }

  private decryptObject(
    object: PDFObject,
    ref: PDFRef,
    transform: ReturnType<CipherTransformFactory['createCipherTransform']>,
  ): PDFObject {
    if (object instanceof PDFHexString) {
      return PDFHexString.fromBytes(transform.decryptBytes(object.asBytes()));
    }

    if (object instanceof PDFString) {
      return PDFString.fromBytes(transform.decryptBytes(object.asBytes()));
    }

    if (object instanceof PDFArray) {
      for (let idx = 0, len = object.size(); idx < len; idx++) {
        object.set(idx, this.decryptObject(object.get(idx), ref, transform));
      }
      return object;
    }

    if (object instanceof PDFRawStream) {
      if (!this.shouldDecrypt(object.dict, ref)) return object;
      this.decryptDictValues(object.dict, ref, transform);
      object.contents = transform.decryptBytes(object.contents);
      return object;
    }

    if (object instanceof PDFDict) {
      if (!this.shouldDecrypt(object, ref)) return object;
      this.decryptDictValues(object, ref, transform);
      return object;
    }

    return object;
  }

  private isSignatureDict(dict: PDFDict): boolean {
    const type = dict.lookup(PDFName.of('Type'));
    if (type !== undefined) {
      return type === PDFName.of('Sig') || type === PDFName.of('DocTimeStamp');
    }
    const byteRange = dict.get(PDFName.of('ByteRange'));
    if (byteRange instanceof PDFArray) return true;
    if (byteRange instanceof PDFRef) {
      const resolved = this.context.lookup(byteRange);
      return resolved === undefined || resolved instanceof PDFArray;
    }
    return false;
  }

  private decryptDictValues(
    dict: PDFDict,
    ref: PDFRef,
    transform: ReturnType<CipherTransformFactory['createCipherTransform']>,
  ): void {
    const isSigDict = this.isSignatureDict(dict);
    const entries = dict.entries();
    for (let idx = 0, len = entries.length; idx < len; idx++) {
      const [key, value] = entries[idx];
      // ISO 32000-2 §7.6.2: the /Contents string of a signature or document
      // time-stamp dictionary is never encrypted.
      if (
        isSigDict &&
        key === PDFName.of('Contents') &&
        (value instanceof PDFHexString || value instanceof PDFString)
      ) {
        continue;
      }
      dict.set(key, this.decryptObject(value, ref, transform));
    }
  }

  protected rememberIndirectStreamLength(
    _ref: PDFRef,
    _stream: PDFRawStream,
    _start: number,
    _lengthRef: PDFRef,
  ): void {}

  private matchStreamOpening(): StreamEOL | undefined {
    if (
      this.matchKeyword(Keywords.streamEOF1) ||
      this.matchKeyword(Keywords.streamEOF2)
    ) {
      return 'crlf';
    }
    if (
      this.matchKeyword(Keywords.streamEOF3) ||
      this.matchKeyword(Keywords.streamEOF4) ||
      this.matchKeyword(Keywords.stream)
    ) {
      return 'lf';
    }
    return undefined;
  }

  protected findEndOfStreamFallback(startPos: Position, streamEOL: StreamEOL) {
    // Move to end of stream, while handling nested streams
    let nestingLvl = 1;
    let end = this.bytes.offset();

    while (!this.bytes.done()) {
      end = this.bytes.offset();

      // ISO 32000: `stream` is followed by CR LF or LF, never by CR alone.
      if (
        this.matchKeyword(Keywords.streamEOF2) ||
        this.matchKeyword(Keywords.streamEOF4)
      ) {
        nestingLvl += 1;
      } else if (
        (streamEOL === 'crlf' && this.matchKeyword(Keywords.EOF1endstream)) ||
        this.matchKeyword(Keywords.EOF2endstream) ||
        this.matchKeyword(Keywords.EOF3endstream) ||
        this.matchKeyword(Keywords.endstream)
      ) {
        nestingLvl -= 1;
      } else {
        this.bytes.next();
      }

      if (nestingLvl === 0) break;
    }

    if (nestingLvl !== 0) throw new PDFStreamParsingError(startPos);

    return end;
  }
}

export default PDFObjectParser;
