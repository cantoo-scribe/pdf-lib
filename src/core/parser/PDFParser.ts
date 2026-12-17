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

interface DeferredStream {
  ref: PDFRef;
  dict: PDFDict;
  lengthRef: PDFRef;
  start: number;
  stream?: PDFRawStream;
  fallbackEnd?: number;
  containerType?: 'ObjStm' | 'XRef';
}

interface DeferredLengthBucket {
  entries: DeferredStream[];
  lastAttemptedLength: number | undefined;
}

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
  private pendingDeferredStreams: DeferredStream[] = [];
  private deferredByLengthRef = new Map<PDFRef, DeferredLengthBucket>();
  private dirtyLengthRefs = new Set<PDFRef>();
  private activeDeferredStream?: DeferredStream;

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

    this.pendingDeferredStreams = [];
    this.deferredByLengthRef.clear();
    this.dirtyLengthRefs.clear();

    this.maybeRecoverRoot();

    if (this.context.lookup(PDFRef.of(0))) {
      console.warn('Removing parsed object: 0 0 R');
      this.context.delete(PDFRef.of(0));
    }

    return this.context;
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
      if (this.matchKeyword(Keywords.header)) {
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

  private assignContextObject(ref: PDFRef, object: PDFObject): void {
    this.context.assign(ref, object);
    this.markLengthRefDirty(ref);
  }

  private markLengthRefDirty = (ref: PDFRef): void => {
    if (
      this.deferredByLengthRef.size > 0 &&
      this.deferredByLengthRef.has(ref)
    ) {
      this.dirtyLengthRefs.add(ref);
    }
  };

  protected onUnresolvedStreamLength(
    ref: PDFRef,
    dict: PDFDict,
    lengthRef: PDFRef,
    start: number,
  ): void {
    const type = dict.get(PDFName.of('Type'));
    const containerType =
      type === PDFName.of('ObjStm')
        ? 'ObjStm'
        : type === PDFName.of('XRef')
          ? 'XRef'
          : undefined;
    const entry: DeferredStream = {
      ref,
      dict,
      lengthRef,
      start,
      containerType,
    };
    this.pendingDeferredStreams.push(entry);
    this.activeDeferredStream = entry;
  }

  protected onDeferredStreamParsed(
    ref: PDFRef,
    stream: PDFRawStream,
    fallbackEnd: number,
  ): void {
    if (
      this.activeDeferredStream &&
      this.activeDeferredStream.ref === ref &&
      this.activeDeferredStream.stream === undefined
    ) {
      this.activeDeferredStream.stream = stream;
      this.activeDeferredStream.fallbackEnd = fallbackEnd;
    }
  }

  private async parseDeferredContainerStream(
    stream: PDFRawStream,
    containerType: 'ObjStm' | 'XRef',
  ): Promise<void> {
    try {
      if (containerType === 'ObjStm') {
        await PDFObjectStreamParser.forStream(
          stream,
          this.shouldWaitForTick,
          this.markLengthRefDirty,
        ).parseIntoContext();
      } else {
        PDFXRefStreamParser.forStream(stream).parseIntoContext();
      }
    } catch (e) {
      if (this.throwOnInvalidObject) throw e;
      if (this.warnOnInvalidObjects) {
        console.warn(`Failed to parse deferred ${containerType} stream:`, e);
      }
    }
  }

  private getResolvedLengthValue(lengthRef: PDFRef): number | undefined {
    const resolvedLength = this.context.lookup(lengthRef);
    return resolvedLength instanceof PDFNumber
      ? resolvedLength.asNumber()
      : undefined;
  }

  private resolveSingleDeferredStream(
    entry: DeferredStream,
    length: number | undefined = this.getResolvedLengthValue(entry.lengthRef),
  ): boolean {
    const current = this.context.lookup(entry.ref);

    // If a later revision already replaced this object, drop the stale entry.
    if (entry.stream !== undefined) {
      if (current !== entry.stream) return true;
    } else if (!(current instanceof PDFInvalidObject)) {
      return true;
    }

    if (length === undefined) return false;

    if (
      entry.stream !== undefined &&
      entry.fallbackEnd !== undefined &&
      entry.fallbackEnd - entry.start === length
    ) {
      // Fallback already captured the exact declared byte range.
      return true;
    }

    const end = this.tryResolveStreamEnd(entry.start, length);
    if (end === undefined) return false;

    const contents = this.decryptStreamContents(
      this.bytes.slice(entry.start, end),
      entry.ref,
    );

    if (entry.stream !== undefined) {
      entry.stream.contents = contents;
    } else {
      const recovered = PDFRawStream.of(entry.dict, contents);
      entry.stream = recovered;
      this.assignContextObject(entry.ref, recovered);
    }

    return true;
  }

  private parkDeferredStream(
    entry: DeferredStream,
    lengthValue: number | undefined,
  ): void {
    const existing = this.deferredByLengthRef.get(entry.lengthRef);
    if (existing) {
      existing.entries.push(entry);
      existing.lastAttemptedLength = lengthValue;
    } else {
      this.deferredByLengthRef.set(entry.lengthRef, {
        entries: [entry],
        lastAttemptedLength: lengthValue,
      });
    }
  }

  private retryDirtyLengthRefs(): void {
    if (this.dirtyLengthRefs.size === 0) return;

    const dirtyRefs = Array.from(this.dirtyLengthRefs);
    this.dirtyLengthRefs.clear();

    for (let idx = 0, len = dirtyRefs.length; idx < len; idx++) {
      const lengthRef = dirtyRefs[idx];
      const bucket = this.deferredByLengthRef.get(lengthRef);
      if (!bucket) continue;

      const lengthValue = this.getResolvedLengthValue(lengthRef);
      if (Object.is(lengthValue, bucket.lastAttemptedLength)) continue;

      bucket.lastAttemptedLength = lengthValue;
      if (lengthValue === undefined) continue;

      const remaining: DeferredStream[] = [];
      for (
        let entryIdx = 0, entryLen = bucket.entries.length;
        entryIdx < entryLen;
        entryIdx++
      ) {
        const entry = bucket.entries[entryIdx];
        if (!this.resolveSingleDeferredStream(entry, lengthValue)) {
          remaining.push(entry);
        }
      }

      if (remaining.length === 0) {
        this.deferredByLengthRef.delete(lengthRef);
      } else {
        bucket.entries = remaining;
      }
    }
  }

  private async resolveDeferredStreams(): Promise<void> {
    if (
      this.pendingDeferredStreams.length === 0 &&
      this.dirtyLengthRefs.size === 0
    ) {
      return;
    }

    const savedOffset = this.bytes.offset();
    try {
      const pending = this.pendingDeferredStreams;
      this.pendingDeferredStreams = [];

      // First pass: resolve and unpack ObjStm/XRef containers within their own
      // section so their unpacked objects become available for regular streams
      // and older containers cannot overwrite later incremental revisions.
      const regular: DeferredStream[] = [];
      for (let idx = 0, len = pending.length; idx < len; idx++) {
        const entry = pending[idx];
        if (entry.containerType) {
          this.resolveSingleDeferredStream(entry);
          if (entry.stream && this.context.lookup(entry.ref) === entry.stream) {
            await this.parseDeferredContainerStream(
              entry.stream,
              entry.containerType,
            );
          }
        } else {
          regular.push(entry);
        }
      }

      // Second pass: retry previously unresolved regular streams only when
      // their /Length target object actually changed since the last attempt.
      this.retryDirtyLengthRefs();

      // Third pass: try newly deferred regular streams from this section.
      for (let idx = 0, len = regular.length; idx < len; idx++) {
        const entry = regular[idx];
        const lengthValue = this.getResolvedLengthValue(entry.lengthRef);
        if (!this.resolveSingleDeferredStream(entry, lengthValue)) {
          this.parkDeferredStream(entry, lengthValue);
        }
      }
    } finally {
      this.bytes.moveTo(savedOffset);
    }
  }

  private consumeActiveDeferredStream(
    ref: PDFRef,
    object: PDFObject,
  ): DeferredStream | undefined {
    const active = this.activeDeferredStream;
    this.activeDeferredStream = undefined;
    return active && active.ref === ref && active.stream === object
      ? active
      : undefined;
  }

  private async parseIndirectObject(): Promise<PDFRef> {
    const ref = this.parseIndirectObjectHeader();

    this.skipWhitespaceAndComments();
    this.activeDeferredStream = undefined;
    const object = this.parseObject(ref);
    const deferredStream = this.consumeActiveDeferredStream(ref, object);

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
      if (deferredStream) {
        deferredStream.containerType = 'ObjStm';
      } else {
        await PDFObjectStreamParser.forStream(
          object,
          this.shouldWaitForTick,
          this.markLengthRefDirty,
        ).parseIntoContext();
      }
    } else if (
      object instanceof PDFRawStream &&
      object.dict.lookup(PDFName.of('Type')) === PDFName.of('XRef')
    ) {
      if (deferredStream) {
        deferredStream.containerType = 'XRef';
      } else {
        PDFXRefStreamParser.forStream(object).parseIntoContext();
      }
    }
    // always register the object and the ref, to properly handle object numeration
    this.assignContextObject(ref, object);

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
    this.assignContextObject(ref, object);

    return ref;
  }

  private async parseIndirectObjects(): Promise<void> {
    this.skipWhitespaceAndComments();

    while (!this.bytes.done() && IsDigit[this.bytes.peek()]) {
      const initialOffset = this.bytes.offset();

      try {
        await this.parseIndirectObject();
      } catch (_e) {
        // TODO: Add tracing/logging mechanism to track when this happens!
        this.activeDeferredStream = undefined;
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
    if (!this.matchKeyword(Keywords.xref)) return;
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
    if (!this.matchKeyword(Keywords.trailer)) return;
    this.skipWhitespaceAndComments();

    const dict = this.parseDict();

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

    this.skipWhitespace();
    this.matchKeyword(Keywords.eof);
    this.skipWhitespaceAndComments();
    this.matchKeyword(Keywords.eof);
    this.skipWhitespaceAndComments();

    return PDFTrailer.forLastCrossRefSectionOffset(offset);
  }

  private async parseDocumentSection(): Promise<void> {
    await this.parseIndirectObjects();
    await this.resolveDeferredStreams();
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
