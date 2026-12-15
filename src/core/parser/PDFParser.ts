import PDFCrossRefSection from '../document/PDFCrossRefSection';
import PDFHeader from '../document/PDFHeader';
import PDFTrailer from '../document/PDFTrailer';
import {
  MissingKeywordError,
  MissingPDFHeaderError,
  ReparseError,
  StalledParserError,
} from '../errors';
import PDFDict from '../objects/PDFDict';
import PDFInvalidObject from '../objects/PDFInvalidObject';
import PDFName from '../objects/PDFName';
import PDFObject from '../objects/PDFObject';
import PDFRawStream from '../objects/PDFRawStream';
import PDFRef from '../objects/PDFRef';
import ByteStream from './ByteStream';
import PDFObjectParser from './PDFObjectParser';
import PDFObjectStreamParser from './PDFObjectStreamParser';
import PDFXRefStreamParser from './PDFXRefStreamParser';
import PDFContext from '../PDFContext';
import CharCodes from '../syntax/CharCodes';
import { Keywords } from '../syntax/Keywords';
import { IsDigit } from '../syntax/Numeric';
import { waitForTick } from '../../utils';
import { CipherTransformFactory } from '../crypto';
import PDFNumber from '../objects/PDFNumber';

class PDFParser extends PDFObjectParser {
  static forBytesWithOptions = (
    pdfBytes: Uint8Array,
    objectsPerTick?: number,
    throwOnInvalidObject?: boolean,
    warnOnInvalidObjects?: boolean,
    capNumbers?: boolean,
    cryptoFactory?: CipherTransformFactory,
    forIncrementalUpdate?: boolean,
  ) =>
    new PDFParser(
      pdfBytes,
      objectsPerTick,
      throwOnInvalidObject,
      warnOnInvalidObjects,
      capNumbers,
      cryptoFactory,
      forIncrementalUpdate,
    );

  private readonly objectsPerTick: number;
  private readonly throwOnInvalidObject: boolean;
  private readonly warnOnInvalidObjects: boolean;
  private alreadyParsed = false;
  private parsedObjects = 0;
  private headerOffset = 0;
  private lastCrossRefOffset?: number;
  private lastStartXRefValid = false;
  private readonly trailerDictsByOffset = new Map<number, PDFDict>();

  constructor(
    pdfBytes: Uint8Array,
    objectsPerTick = Infinity,
    throwOnInvalidObject = false,
    warnOnInvalidObjects = false,
    capNumbers = false,
    cryptoFactory?: CipherTransformFactory,
    forIncrementalUpdate = false,
  ) {
    super(
      ByteStream.of(pdfBytes),
      PDFContext.create(),
      capNumbers,
      cryptoFactory,
    );
    this.objectsPerTick = objectsPerTick;
    this.throwOnInvalidObject = throwOnInvalidObject;
    this.warnOnInvalidObjects = warnOnInvalidObjects;
    this.context.isDecrypted = !!cryptoFactory?.encryptionKey;
    this.context.pdfFileDetails.pdfSize = pdfBytes.length;
    if (forIncrementalUpdate) {
      this.context.pdfFileDetails.originalBytes = pdfBytes;
    }
  }

  async parseDocument(): Promise<PDFContext> {
    if (this.alreadyParsed) {
      throw new ReparseError('PDFParser', 'parseDocument');
    }
    this.alreadyParsed = true;

    this.context.header = this.parseHeader();

    let prevOffset;
    while (!this.bytes.done()) {
      await this.parseDocumentSection();
      const offset = this.bytes.offset();
      if (offset === prevOffset) {
        throw new StalledParserError(this.bytes.position());
      }
      prevOffset = offset;
    }

    this.resolveTrailerFromStartXRef();
    this.maybeRecoverRoot();

    if (this.context.lookup(PDFRef.of(0))) {
      console.warn('Removing parsed object: 0 0 R');
      this.context.delete(PDFRef.of(0));
    }

    return this.context;
  }

  private lookupTrailerDictAtOffset(offset: number): PDFDict | undefined {
    const tryAt = (pos: number): PDFDict | undefined => {
      const exact = this.trailerDictsByOffset.get(pos);
      if (exact) return exact;
      if (pos >= 0 && pos < this.context.pdfFileDetails.pdfSize) {
        const saved = this.bytes.offset();
        this.bytes.moveTo(pos);
        this.skipWhitespaceAndComments();
        const aligned = this.bytes.offset();
        this.bytes.moveTo(saved);
        return this.trailerDictsByOffset.get(aligned);
      }
      return undefined;
    };
    const direct = tryAt(offset);
    if (direct) return direct;
    return this.headerOffset > 0
      ? tryAt(offset + this.headerOffset)
      : undefined;
  }

  private resolveTrailerFromStartXRef(): void {
    const startXRef = this.context.pdfFileDetails.prevStartXRef;
    if (!this.lastStartXRefValid || startXRef === undefined || startXRef <= 0) {
      return;
    }

    const visited = new Set<number>();
    let resolved: PDFContext['trailerInfo'] | undefined;
    let brokenChain = false;

    const optionalNumber = (
      dict: PDFDict,
      name: string,
    ): PDFNumber | undefined => {
      const val = dict.lookup(PDFName.of(name));
      return val instanceof PDFNumber ? val : undefined;
    };

    const mergeTrailer = (dict: PDFDict) => {
      if (!resolved) resolved = {};
      if (resolved.Size === undefined) {
        resolved.Size = optionalNumber(dict, 'Size');
      }
      if (resolved.Root === undefined) {
        resolved.Root = dict.get(PDFName.of('Root'));
      }
      if (resolved.Encrypt === undefined) {
        resolved.Encrypt = dict.get(PDFName.of('Encrypt'));
      }
      if (resolved.Info === undefined) {
        resolved.Info = dict.get(PDFName.of('Info'));
      }
      if (resolved.ID === undefined) {
        resolved.ID = dict.get(PDFName.of('ID'));
      }
    };

    let nextOffset: number | undefined = startXRef;
    while (nextOffset !== undefined) {
      if (nextOffset <= 0 || visited.has(nextOffset)) {
        if (resolved) brokenChain = true;
        break;
      }
      visited.add(nextOffset);
      const dict = this.lookupTrailerDictAtOffset(nextOffset);
      if (!dict) {
        if (resolved) brokenChain = true;
        break;
      }
      mergeTrailer(dict);

      if (dict.get(PDFName.of('XRefStm'), true) !== undefined) {
        const xrefStm = optionalNumber(dict, 'XRefStm');
        const stmOffset = xrefStm ? xrefStm.asNumber() : -1;
        if (stmOffset <= 0 || visited.has(stmOffset)) {
          brokenChain = true;
        } else {
          visited.add(stmOffset);
          const stmDict = this.lookupTrailerDictAtOffset(stmOffset);
          if (stmDict) mergeTrailer(stmDict);
          else brokenChain = true;
        }
      }

      if (dict.get(PDFName.of('Prev'), true) === undefined) break;
      const prev = optionalNumber(dict, 'Prev');
      if (!prev) {
        brokenChain = true;
        break;
      }
      nextOffset = prev.asNumber();
    }

    if (!resolved) return;

    if (brokenChain) {
      const fallback = this.context.trailerInfo;
      if (resolved.Size === undefined) resolved.Size = fallback.Size;
      if (resolved.Root === undefined) resolved.Root = fallback.Root;
      if (resolved.Encrypt === undefined) resolved.Encrypt = fallback.Encrypt;
      if (resolved.Info === undefined) resolved.Info = fallback.Info;
      if (resolved.ID === undefined) resolved.ID = fallback.ID;
    }

    this.context.trailerInfo = resolved;
  }

  private maybeRecoverRoot(): void {
    const isValidCatalog = (obj?: PDFObject) =>
      obj instanceof PDFDict &&
      obj.lookup(PDFName.of('Type')) === PDFName.of('Catalog');

    const catalog = this.context.lookup(this.context.trailerInfo.Root);

    if (!isValidCatalog(catalog)) {
      const indirectObjects = this.context.enumerateIndirectObjects();
      for (let idx = 0, len = indirectObjects.length; idx < len; idx++) {
        const [ref, object] = indirectObjects[idx];
        if (isValidCatalog(object)) {
          this.context.trailerInfo.Root = ref;
        }
      }
    }
  }

  private parseHeader(): PDFHeader {
    while (!this.bytes.done()) {
      const headerOffset = this.bytes.offset();
      if (this.matchKeyword(Keywords.header)) {
        this.headerOffset = headerOffset;
        const major = this.parseRawInt();
        this.bytes.assertNext(CharCodes.Period);
        const minor = this.parseRawInt();
        const header = PDFHeader.forVersion(major, minor);
        this.skipBinaryHeaderComment();
        return header;
      }
      this.bytes.next();
    }

    throw new MissingPDFHeaderError(this.bytes.position());
  }

  private parseIndirectObjectHeader(): PDFRef {
    this.skipWhitespaceAndComments();
    const objectNumber = this.parseRawInt();

    this.skipWhitespaceAndComments();
    const generationNumber = this.parseRawInt();

    this.skipWhitespaceAndComments();
    if (!this.matchKeyword(Keywords.obj)) {
      throw new MissingKeywordError(this.bytes.position(), Keywords.obj);
    }

    return PDFRef.of(objectNumber, generationNumber);
  }

  private matchIndirectObjectHeader(): boolean {
    const initialOffset = this.bytes.offset();
    try {
      this.parseIndirectObjectHeader();
      return true;
    } catch (_e) {
      this.bytes.moveTo(initialOffset);
      return false;
    }
  }

  private shouldWaitForTick = () => {
    this.parsedObjects += 1;
    return this.parsedObjects % this.objectsPerTick === 0;
  };

  private async parseIndirectObject(objectOffset?: number): Promise<PDFRef> {
    const ref = this.parseIndirectObjectHeader();

    this.skipWhitespaceAndComments();
    const object = this.parseObject(ref);

    this.skipWhitespaceAndComments();
    // if (!this.matchKeyword(Keywords.endobj)) {
    // throw new MissingKeywordError(this.bytes.position(), Keywords.endobj);
    // }

    // TODO: Log a warning if this fails...
    this.matchKeyword(Keywords.endobj);

    if (
      object instanceof PDFRawStream &&
      object.dict.lookup(PDFName.of('Type')) === PDFName.of('ObjStm')
    ) {
      await PDFObjectStreamParser.forStream(
        object,
        this.shouldWaitForTick,
      ).parseIntoContext();
    } else if (
      object instanceof PDFRawStream &&
      object.dict.lookup(PDFName.of('Type')) === PDFName.of('XRef')
    ) {
      this.lastStartXRefValid = false;
      if (objectOffset !== undefined) {
        this.trailerDictsByOffset.set(objectOffset, object.dict);
      }
      PDFXRefStreamParser.forStream(object).parseIntoContext();
    }
    // always register the object and the ref, to properly handle object numeration
    this.context.assign(ref, object);

    return ref;
  }

  // TODO: Improve and clean this up
  private tryToParseInvalidIndirectObject() {
    const startPos = this.bytes.position();

    const msg = `Trying to parse invalid object: ${JSON.stringify(startPos)})`;
    if (this.throwOnInvalidObject) throw new Error(msg);
    if (this.warnOnInvalidObjects) console.warn(msg);

    const ref = this.parseIndirectObjectHeader();

    if (this.warnOnInvalidObjects) console.warn(`Invalid object ref: ${ref}`);

    this.skipWhitespaceAndComments();
    const start = this.bytes.offset();

    let failed = true;
    while (!this.bytes.done()) {
      if (this.matchKeyword(Keywords.endobj)) {
        failed = false;
      }
      if (!failed) break;
      this.bytes.next();
    }

    // The loop above only exits early when `endobj` was matched, so `failed`
    // means we reached EOF without finding it — the object never closes. Drop
    // it instead of failing the whole parse, and rewind so the caller can still
    // pick up an xref section or trailer that follows the broken object.
    if (failed) {
      this.bytes.moveTo(start);
      return;
    }

    const end = this.bytes.offset() - Keywords.endobj.length;

    const object = PDFInvalidObject.of(this.bytes.slice(start, end));
    this.context.assign(ref, object);

    return ref;
  }

  private async parseIndirectObjects(): Promise<void> {
    this.skipWhitespaceAndComments();

    while (!this.bytes.done() && IsDigit[this.bytes.peek()]) {
      const initialOffset = this.bytes.offset();

      try {
        await this.parseIndirectObject(initialOffset);
      } catch (_e) {
        // TODO: Add tracing/logging mechanism to track when this happens!
        this.bytes.moveTo(initialOffset);
        this.tryToParseInvalidIndirectObject();
      }
      this.skipWhitespaceAndComments();

      // TODO: Can this be done only when needed, to avoid harming performance?
      this.skipJibberish();

      if (this.shouldWaitForTick()) await waitForTick();
    }
  }

  private maybeParseCrossRefSection(): PDFCrossRefSection | void {
    this.skipWhitespaceAndComments();
    const xrefOffset = this.bytes.offset();
    if (!this.matchKeyword(Keywords.xref)) return;
    this.lastCrossRefOffset = xrefOffset;
    this.skipWhitespaceAndComments();

    let objectNumber = -1;
    const xref = PDFCrossRefSection.createEmpty();

    while (!this.bytes.done() && IsDigit[this.bytes.peek()]) {
      const firstInt = this.parseRawInt();
      this.skipWhitespaceAndComments();

      // Check if second digit is valid integer
      if (!IsDigit[this.bytes.peek()]) {
        return PDFCrossRefSection.createEmpty();
      }

      const secondInt = this.parseRawInt();
      this.skipWhitespaceAndComments();

      const byte = this.bytes.peek();
      if (byte === CharCodes.n || byte === CharCodes.f) {
        const ref = PDFRef.of(objectNumber, secondInt);
        if (this.bytes.next() === CharCodes.n) {
          xref.addEntry(ref, firstInt);
        } else {
          // this.context.delete(ref);
          xref.addDeletedEntry(ref, firstInt);
        }
        objectNumber += 1;
      } else {
        objectNumber = firstInt;
      }
      this.skipWhitespaceAndComments();
    }

    return xref;
  }

  private maybeParseTrailerDict(): void {
    this.skipWhitespaceAndComments();
    const trailerOffset = this.bytes.offset();
    if (!this.matchKeyword(Keywords.trailer)) return;
    this.skipWhitespaceAndComments();

    const dict = this.parseDict();
    this.lastStartXRefValid = false;
    this.trailerDictsByOffset.set(
      this.lastCrossRefOffset !== undefined
        ? this.lastCrossRefOffset
        : trailerOffset,
      dict,
    );
    this.lastCrossRefOffset = undefined;

    const { context } = this;
    context.trailerInfo = {
      Size:
        dict.lookupMaybe(PDFName.of('Size'), PDFNumber) ||
        context.trailerInfo.Size,
      Root: dict.get(PDFName.of('Root')) || context.trailerInfo.Root,
      Encrypt: dict.get(PDFName.of('Encrypt')) || context.trailerInfo.Encrypt,
      Info: dict.get(PDFName.of('Info')) || context.trailerInfo.Info,
      ID: dict.get(PDFName.of('ID')) || context.trailerInfo.ID,
    };
    // if open for incremental update, then deleted objects need to be preserved, and largestObjectNumber has to be at least Size-1.
    // Use Math.max so a later section with a smaller Size (e.g. linearized PDFs) cannot lower the value.
    if (context.trailerInfo.Size && context.pdfFileDetails.originalBytes) {
      context.largestObjectNumber = Math.max(
        context.largestObjectNumber,
        context.trailerInfo.Size.asNumber() - 1,
      );
    }
  }

  private maybeParseTrailer(): PDFTrailer | void {
    this.skipWhitespaceAndComments();
    if (!this.matchKeyword(Keywords.startxref)) return;
    this.skipWhitespaceAndComments();

    const offset = this.parseRawInt();
    this.context.pdfFileDetails.prevStartXRef = offset;
    this.lastStartXRefValid = true;

    this.skipWhitespace();
    this.matchKeyword(Keywords.eof);
    this.skipWhitespaceAndComments();
    this.matchKeyword(Keywords.eof);
    this.skipWhitespaceAndComments();

    return PDFTrailer.forLastCrossRefSectionOffset(offset);
  }

  private async parseDocumentSection(): Promise<void> {
    this.lastCrossRefOffset = undefined;
    await this.parseIndirectObjects();
    this.maybeParseCrossRefSection();
    this.maybeParseTrailerDict();
    this.maybeParseTrailer();

    // TODO: Can this be done only when needed, to avoid harming performance?
    this.skipJibberish();
  }

  /**
   * This operation is not necessary for valid PDF files. But some invalid PDFs
   * contain jibberish in between indirect objects. This method is designed to
   * skip past that jibberish, should it exist, until it reaches the next
   * indirect object header, an xref table section, or the file trailer.
   */
  private skipJibberish(): void {
    this.skipWhitespaceAndComments();
    while (!this.bytes.done()) {
      const initialOffset = this.bytes.offset();
      const byte = this.bytes.peek();
      const isAlphaNumeric = byte >= CharCodes.Space && byte <= CharCodes.Tilde;
      if (isAlphaNumeric) {
        if (
          this.matchKeyword(Keywords.xref) ||
          this.matchKeyword(Keywords.trailer) ||
          this.matchKeyword(Keywords.startxref) ||
          this.matchIndirectObjectHeader()
        ) {
          this.bytes.moveTo(initialOffset);
          break;
        }
      }
      this.bytes.next();
    }
  }

  /**
   * Skips the binary comment following a PDF header. The specification
   * defines this binary comment (section 7.5.2 File Header) as a sequence of 4
   * or more bytes that are 128 or greater, and which are preceded by a "%".
   *
   * This would imply that to strip out this binary comment, we could check for
   * a sequence of bytes starting with "%", and remove all subsequent bytes that
   * are 128 or greater. This works for many documents that properly comply with
   * the spec. But in the wild, there are PDFs that omit the leading "%", and
   * include bytes that are less than 128 (e.g. 0 or 1). So in order to parse
   * these headers correctly, we just throw out all bytes leading up to the
   * first indirect object header.
   */
  private skipBinaryHeaderComment(): void {
    this.skipWhitespaceAndComments();
    try {
      const initialOffset = this.bytes.offset();
      this.parseIndirectObjectHeader();
      this.bytes.moveTo(initialOffset);
    } catch (_e) {
      this.bytes.next();
      this.skipWhitespaceAndComments();
    }
  }
}

export default PDFParser;
