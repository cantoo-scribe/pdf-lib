import PDFCrossRefSection from '../document/PDFCrossRefSection';
import PDFHeader from '../document/PDFHeader';
import PDFTrailer from '../document/PDFTrailer';
import {
  DecodedStreamTooLargeError,
  MissingKeywordError,
  MissingPDFHeaderError,
  ReparseError,
  StalledParserError,
} from '../errors';
import PDFArray from '../objects/PDFArray';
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
import PDFCatalog from '../structures/PDFCatalog';
import PDFPageLeaf from '../structures/PDFPageLeaf';
import PDFPageTree from '../structures/PDFPageTree';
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
  private trailerSections: { offsets: number[]; dict: PDFDict }[] = [];
  private lastClassicXRefOffset?: number;
  private trailerClosedByStartXRef = false;
  private pendingIndirectLengths: {
    ref: PDFRef;
    stream: PDFRawStream;
    start: number;
    lengthRef: PDFRef;
  }[] = [];
  private uncompressedObjects = new Map<PDFRef, PDFObject>();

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

  setMaxDecodedStreamLength(maxDecodedStreamLength: number): this {
    this.context.maxDecodedStreamLength = maxDecodedStreamLength;
    return this;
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

    this.resolvePendingIndirectLengths();
    this.pendingIndirectLengths = [];

    this.resolveTrailerInfo();
    this.decryptUncompressedObjects(this.uncompressedObjects);
    // After decryption: wrapping a dictionary replaces it in the context, and
    // decryption skips objects that have already been replaced.
    this.maybeRecoverRoot();

    if (this.context.lookup(PDFRef.of(0))) {
      console.warn('Removing parsed object: 0 0 R');
      this.context.delete(PDFRef.of(0));
    }

    return this.context;
  }

  private resolveTrailerInfo(): void {
    const sequential = this.mergeTrailers(
      this.trailerSections.map((section) => section.dict),
      false,
    );
    this.updateLargestObjectNumber();

    const startXRef = this.context.pdfFileDetails.prevStartXRef;
    if (
      this.trailerClosedByStartXRef &&
      startXRef !== undefined &&
      startXRef > 0
    ) {
      const chain = this.collectTrailerChain(startXRef);
      if (chain) {
        const chained = this.mergeTrailers(chain.dicts, true);
        if (chain.broken) this.fillMissingTrailerFields(chained, sequential);
        this.context.trailerInfo = chained;
        return;
      }
    }

    this.context.trailerInfo = sequential;
  }

  private trailerNumber(dict: PDFDict, name: string): PDFNumber | undefined {
    const value = dict.lookup(PDFName.of(name));
    return value instanceof PDFNumber ? value : undefined;
  }

  private fillMissingTrailerFields(
    target: PDFContext['trailerInfo'],
    source: PDFContext['trailerInfo'],
  ): void {
    if (target.Size === undefined) target.Size = source.Size;
    for (const key of ['Root', 'Encrypt', 'Info', 'ID'] as const) {
      if (target[key] === undefined) target[key] = source[key];
    }
  }

  private mergeTrailers(
    dicts: PDFDict[],
    keepFirstDefined: boolean,
  ): PDFContext['trailerInfo'] {
    const trailerInfo: PDFContext['trailerInfo'] = {};
    for (let idx = 0, len = dicts.length; idx < len; idx++) {
      const dict = dicts[idx];
      const size = this.trailerNumber(dict, 'Size');
      if (size && (!keepFirstDefined || trailerInfo.Size === undefined)) {
        trailerInfo.Size = size;
      }
      for (const key of ['Root', 'Encrypt', 'Info', 'ID'] as const) {
        const value = dict.get(PDFName.of(key));
        if (value && (!keepFirstDefined || trailerInfo[key] === undefined)) {
          trailerInfo[key] = value;
        }
      }
    }
    return trailerInfo;
  }

  private collectTrailerChain(
    startXRef: number,
  ): { dicts: PDFDict[]; broken: boolean } | undefined {
    const firstDict = this.lookupTrailerDict(startXRef);
    if (!firstDict) return undefined;

    const dicts: PDFDict[] = [];
    const visited = new Set<number>();
    let broken = false;
    let nextOffset: number | undefined = startXRef;
    let dict: PDFDict | undefined = firstDict;

    while (nextOffset !== undefined && dict) {
      if (visited.has(nextOffset)) {
        broken = true;
        break;
      }
      visited.add(nextOffset);
      dicts.push(dict);

      if (dict.get(PDFName.of('XRefStm'), true) !== undefined) {
        const xrefStm = this.trailerNumber(dict, 'XRefStm');
        const stmOffset = xrefStm ? xrefStm.asNumber() : -1;
        const stmDict =
          stmOffset > 0 && !visited.has(stmOffset)
            ? this.lookupTrailerDict(stmOffset)
            : undefined;
        if (stmDict) {
          visited.add(stmOffset);
          dicts.push(stmDict);
        } else {
          broken = true;
        }
      }

      if (dict.get(PDFName.of('Prev'), true) === undefined) break;
      const prev = this.trailerNumber(dict, 'Prev');
      if (!prev || prev.asNumber() <= 0) {
        broken = true;
        break;
      }
      nextOffset = prev.asNumber();
      dict = this.lookupTrailerDict(nextOffset);
      if (!dict) broken = true;
    }

    return { dicts, broken };
  }

  private updateLargestObjectNumber(): void {
    if (!this.context.pdfFileDetails.originalBytes) return;
    for (let idx = 0, len = this.trailerSections.length; idx < len; idx++) {
      const size = this.trailerNumber(this.trailerSections[idx].dict, 'Size');
      if (size) {
        this.context.largestObjectNumber = Math.max(
          this.context.largestObjectNumber,
          size.asNumber() - 1,
        );
      }
    }
  }

  private rememberTrailerDict(offsets: number[], dict: PDFDict): void {
    this.trailerSections.push({ offsets, dict });
  }

  private lookupTrailerDict(rawOffset: number): PDFDict | undefined {
    const offsets = [rawOffset];
    if (rawOffset >= 0 && rawOffset < this.context.pdfFileDetails.pdfSize) {
      const savedOffset = this.bytes.offset();
      try {
        this.bytes.moveTo(rawOffset);
        this.skipWhitespaceAndComments();
        offsets.push(this.bytes.offset());
      } finally {
        this.bytes.moveTo(savedOffset);
      }
    }

    for (let idx = 0, len = this.trailerSections.length; idx < len; idx++) {
      const section = this.trailerSections[idx];
      if (section.offsets.some((offset) => offsets.includes(offset))) {
        return section.dict;
      }
    }
    return undefined;
  }

  private maybeRecoverRoot(): void {
    const Catalog = PDFName.of('Catalog');
    let rootRef = this.context.trailerInfo.Root;
    if (!this.hasType(this.context.lookup(rootRef), Catalog)) {
      let untyped: PDFRef | undefined;
      const objects = this.context.enumerateIndirectObjects();
      for (let idx = 0, len = objects.length; idx < len; idx++) {
        const [ref, object] = objects[idx];
        if (this.hasType(object, Catalog)) rootRef = ref;
        else if (this.isCatalog(object)) untyped = ref;
      }
      const root = this.context.lookup(rootRef);
      if (untyped && !this.hasType(root, Catalog) && !this.isCatalog(root)) {
        rootRef = untyped;
      }
      this.context.trailerInfo.Root = rootRef;
    }

    const root = this.context.lookup(rootRef);
    if (
      !(rootRef instanceof PDFRef) ||
      !(root instanceof PDFDict) ||
      !this.isCatalog(root)
    ) {
      return;
    }

    const catalog =
      root instanceof PDFCatalog
        ? root
        : this.promote(root, rootRef, PDFCatalog.fromMapWithContext, Catalog);
    this.recoverPageTree(catalog.get(PDFName.of('Pages')), new Set());
  }

  private recoverPageTree(
    node: PDFObject | undefined,
    visited: Set<PDFRef>,
  ): void {
    if (!(node instanceof PDFRef) || visited.has(node)) return;
    visited.add(node);

    const dict = this.context.lookup(node);
    if (!(dict instanceof PDFDict)) return;

    if (this.isPageTree(dict)) {
      const tree =
        dict instanceof PDFPageTree
          ? dict
          : this.promote(
              dict,
              node,
              PDFPageTree.fromMapWithContext,
              PDFName.of('Pages'),
            );
      const kids = tree.lookupMaybe(PDFName.of('Kids'), PDFArray);
      if (!kids) return;
      for (let idx = 0, len = kids.size(); idx < len; idx++) {
        this.recoverPageTree(kids.get(idx), visited);
      }
    } else if (!(dict instanceof PDFPageLeaf) && this.isPage(dict)) {
      this.promote(dict, node, PDFPageLeaf.fromMapWithContext, PDFName.Page);
    }
  }

  private hasType(obj: PDFObject | undefined, type: PDFName): boolean {
    return obj instanceof PDFDict && obj.lookup(PDFName.Type) === type;
  }

  private isCatalog(obj?: PDFObject): boolean {
    return (
      this.hasType(obj, PDFName.of('Catalog')) ||
      (obj instanceof PDFDict &&
        !obj.lookup(PDFName.Type) &&
        this.isPageTree(obj.lookup(PDFName.of('Pages'))))
    );
  }

  private isPageTree(obj?: PDFObject): boolean {
    return (
      obj instanceof PDFDict &&
      !(obj instanceof PDFCatalog) &&
      (obj instanceof PDFPageTree ||
        this.hasType(obj, PDFName.of('Pages')) ||
        (!obj.lookup(PDFName.Type) &&
          obj.lookup(PDFName.of('Kids')) instanceof PDFArray &&
          !obj.has(PDFName.of('FT')) &&
          !obj.has(PDFName.of('T'))))
    );
  }

  private isPage(obj: PDFDict): boolean {
    return (
      this.hasType(obj, PDFName.Page) ||
      (!obj.lookup(PDFName.Type) &&
        !obj.has(PDFName.of('Subtype')) &&
        !obj.has(PDFName.of('FT')) &&
        (obj.has(PDFName.Parent) || obj.has(PDFName.MediaBox)))
    );
  }

  private promote<T extends PDFDict>(
    dict: PDFDict,
    ref: PDFRef,
    fromMapWithContext: (
      map: ReturnType<PDFDict['asMap']>,
      context: PDFContext,
    ) => T,
    type: PDFName,
  ): T {
    const promoted = fromMapWithContext(dict.asMap(), this.context);
    promoted.set(PDFName.Type, type);
    this.context.assign(ref, promoted);
    return promoted;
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

  protected rememberIndirectStreamLength(
    ref: PDFRef,
    stream: PDFRawStream,
    start: number,
    lengthRef: PDFRef,
  ): void {
    this.pendingIndirectLengths.push({ ref, stream, start, lengthRef });
  }

  private resolvePendingIndirectLengths(): void {
    if (this.pendingIndirectLengths.length === 0) return;

    const savedOffset = this.bytes.offset();

    try {
      for (
        let idx = 0, len = this.pendingIndirectLengths.length;
        idx < len;
        idx++
      ) {
        const entry = this.pendingIndirectLengths[idx];
        if (this.context.lookup(entry.ref) !== entry.stream) continue;

        const lengthObj = this.context.lookup(entry.lengthRef);
        if (!(lengthObj instanceof PDFNumber)) continue;

        const length = lengthObj.asNumber();
        if (!Number.isInteger(length) || length < 0) continue;

        const end = entry.start + length;
        this.bytes.moveTo(end);
        if (this.bytes.done()) continue;
        this.skipWhitespaceAndComments();
        if (!this.matchKeyword(Keywords.endstream)) continue;

        entry.stream.contents = this.bytes.slice(entry.start, end);
      }
    } finally {
      this.bytes.moveTo(savedOffset);
    }
  }

  private async parseIndirectObject(): Promise<PDFRef> {
    const objectOffset = this.bytes.offset();
    const ref = this.parseIndirectObjectHeader();

    this.skipWhitespaceAndComments();
    const object = this.parseObject(ref);
    this.uncompressedObjects.set(ref, object);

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
        this.plaintextObjectStream(object, ref),
        this.shouldWaitForTick,
      ).parseIntoContext();
    } else if (
      object instanceof PDFRawStream &&
      object.dict.lookup(PDFName.of('Type')) === PDFName.of('XRef')
    ) {
      this.rememberTrailerDict([objectOffset], object.dict);
      this.trailerClosedByStartXRef = false;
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
    this.skipWhitespaceAndCommentsAtObjectBoundary();

    while (!this.bytes.done() && IsDigit[this.bytes.peek()]) {
      const initialOffset = this.bytes.offset();

      try {
        await this.parseIndirectObject();
      } catch (e) {
        if (e instanceof DecodedStreamTooLargeError) throw e;
        // TODO: Add tracing/logging mechanism to track when this happens!
        this.bytes.moveTo(initialOffset);
        this.tryToParseInvalidIndirectObject();
      }
      this.skipWhitespaceAndCommentsAtObjectBoundary();

      // TODO: Can this be done only when needed, to avoid harming performance?
      this.skipJibberish();

      if (this.shouldWaitForTick()) await waitForTick();
    }
  }

  private maybeParseCrossRefSection(): PDFCrossRefSection | void {
    this.skipWhitespaceAndComments();
    const xrefOffset = this.bytes.offset();
    if (!this.matchKeyword(Keywords.xref)) return;
    this.lastClassicXRefOffset = xrefOffset;
    this.trailerClosedByStartXRef = false;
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
    const offsets =
      this.lastClassicXRefOffset !== undefined
        ? [this.lastClassicXRefOffset, trailerOffset]
        : [trailerOffset];
    this.rememberTrailerDict(offsets, dict);
    this.lastClassicXRefOffset = undefined;
    this.trailerClosedByStartXRef = false;
  }

  private maybeParseTrailer(): PDFTrailer | void {
    this.skipWhitespaceAndComments();
    if (!this.matchKeyword(Keywords.startxref)) return;
    this.trailerClosedByStartXRef = true;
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
    this.skipWhitespaceAndCommentsAtObjectBoundary();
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
    this.skipWhitespaceAndCommentsAtObjectBoundary();
    try {
      const initialOffset = this.bytes.offset();
      this.parseIndirectObjectHeader();
      this.bytes.moveTo(initialOffset);
    } catch (_e) {
      this.bytes.next();
      this.skipWhitespaceAndCommentsAtObjectBoundary();
    }
  }
}

export default PDFParser;
