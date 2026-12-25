import {
  Font,
  Fontkit,
  Glyph,
  TypeFeatures,
  asFont,
} from '../../types/fontkit';

import { createCmap } from './CMap';
import { deriveFontFlags } from './FontFlags';
import PDFHexString from '../objects/PDFHexString';
import PDFObject from '../objects/PDFObject';
import PDFRef from '../objects/PDFRef';
import PDFString from '../objects/PDFString';
import PDFContext from '../PDFContext';
import { Cache, toHexStringOfMinLength } from '../../utils';

/**
 * A note of thanks to the developers of https://github.com/foliojs/pdfkit, as
 * this class borrows from:
 *   https://github.com/devongovett/pdfkit/blob/e71edab0dd4657b5a767804ba86c94c58d01fbca/lib/image/jpeg.coffee
 */
class CustomFontEmbedder {
  static async for(
    fontkit: Fontkit,
    fontData: Uint8Array,
    customName?: string,
    fontFeatures?: TypeFeatures,
    postscriptName?: string,
  ) {
    const font = asFont(await fontkit.create(fontData, postscriptName));
    return new CustomFontEmbedder(font, fontData, customName, fontFeatures);
  }

  readonly font: Font;
  readonly scale: number;
  readonly fontData: Uint8Array;
  readonly fontName: string;
  readonly customName: string | undefined;
  readonly fontFeatures: TypeFeatures | undefined;

  protected baseFontName: string;
  protected glyphCache: Cache<Glyph[]>;
  /** Glyphs encodeText has emitted, snapshotted by original font id. */
  private encodedGlyphs: Map<number, Glyph>;
  private fontDictsDirty: boolean;
  private fontDictRef?: PDFRef;
  private cidFontDictRef?: PDFRef;
  private unicodeCMapRef?: PDFRef;
  private fontDescriptorRef?: PDFRef;
  private fontStreamRef?: PDFRef;

  protected constructor(
    font: Font,
    fontData: Uint8Array,
    customName?: string,
    fontFeatures?: TypeFeatures,
  ) {
    this.font = font;
    this.scale = 1000 / this.font.unitsPerEm;
    this.fontData = fontData;
    this.fontName = this.font.postscriptName || 'Font';
    this.customName = customName;
    this.fontFeatures = fontFeatures;

    this.baseFontName = '';
    this.encodedGlyphs = new Map();
    this.fontDictsDirty = true;
    this.glyphCache = Cache.populatedBy(this.encodedGlyphsSortedByCid);
  }

  /**
   * Encode the JavaScript string into this font. (JavaScript encodes strings in
   * Unicode, but embedded fonts use their own custom encodings)
   */
  encodeText(text: string): PDFHexString {
    const { glyphs } = this.font.layout(text, this.fontFeatures);
    const hexCodes = new Array(glyphs.length);
    for (let idx = 0, len = glyphs.length; idx < len; idx++) {
      const glyph = glyphs[idx];
      this.rememberGlyph(glyph);
      hexCodes[idx] = toHexStringOfMinLength(this.encodeGlyphId(glyph), 4);
    }
    this.glyphCache.invalidate();
    this.fontDictsDirty = true;
    return PDFHexString.of(hexCodes.join(''));
  }

  needsReembed(): boolean {
    return this.fontDictsDirty;
  }

  glyphCountOfText(text: string): number {
    const { glyphs } = this.font.layout(text, this.fontFeatures);
    return glyphs.length;
  }

  // The advanceWidth takes into account kerning automatically, so we don't
  // have to do that manually like we do for the standard fonts.
  widthOfTextAtSize(text: string, size: number): number {
    const { glyphs } = this.font.layout(text, this.fontFeatures);
    let totalWidth = 0;
    for (let idx = 0, len = glyphs.length; idx < len; idx++) {
      totalWidth += glyphs[idx].advanceWidth * this.scale;
    }
    const scale = size / 1000;
    return totalWidth * scale;
  }

  heightOfFontAtSize(
    size: number,
    options: { descender?: boolean } = {},
  ): number {
    const { descender = true } = options;

    const { ascent, descent, bbox } = this.font;
    const yTop = (ascent || bbox.maxY) * this.scale;
    const yBottom = (descent || bbox.minY) * this.scale;

    let height = yTop - yBottom;
    if (!descender) height -= Math.abs(descent) || 0;

    return (height / 1000) * size;
  }

  sizeOfFontAtHeight(height: number): number {
    const { ascent, descent, bbox } = this.font;
    const yTop = (ascent || bbox.maxY) * this.scale;
    const yBottom = (descent || bbox.minY) * this.scale;
    return (1000 * height) / (yTop - yBottom);
  }

  async embedIntoContext(context: PDFContext, ref?: PDFRef): Promise<PDFRef> {
    if (!this.baseFontName) {
      this.baseFontName =
        this.customName || context.addRandomSuffix(this.fontName);
    }
    this.fontDictRef = await this.embedFontDict(
      context,
      ref ?? this.fontDictRef,
    );
    this.fontDictsDirty = false;
    return this.fontDictRef;
  }

  protected rememberGlyph(glyph: Glyph): void {
    this.encodedGlyphs.set(glyph.id, {
      id: glyph.id,
      advanceWidth: glyph.advanceWidth,
      codePoints: glyph.codePoints.slice(),
    });
  }

  /** CID written into the content stream. Identity with the font glyph id. */
  protected encodeGlyphId(glyph: Glyph): number {
    return glyph.id;
  }

  protected async embedFontDict(
    context: PDFContext,
    ref?: PDFRef,
  ): Promise<PDFRef> {
    this.cidFontDictRef = await this.embedCIDFontDict(context);
    this.unicodeCMapRef = this.embedUnicodeCmap(context);

    const fontDict = context.obj({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: this.baseFontName,
      Encoding: 'Identity-H',
      DescendantFonts: [this.cidFontDictRef],
      ToUnicode: this.unicodeCMapRef,
    });

    return this.assignOrRegister(context, ref, fontDict);
  }

  protected isCFF(): boolean {
    return this.font.cff;
  }

  protected async embedCIDFontDict(context: PDFContext): Promise<PDFRef> {
    this.fontDescriptorRef = await this.embedFontDescriptor(context);

    const cidFontDict = context.obj({
      Type: 'Font',
      Subtype: this.isCFF() ? 'CIDFontType0' : 'CIDFontType2',
      CIDToGIDMap: 'Identity',
      BaseFont: this.baseFontName,
      CIDSystemInfo: {
        Registry: PDFString.of('Adobe'),
        Ordering: PDFString.of('Identity'),
        Supplement: 0,
      },
      FontDescriptor: this.fontDescriptorRef,
      W: this.computeWidths(),
    });

    return this.assignOrRegister(context, this.cidFontDictRef, cidFontDict);
  }

  protected async embedFontDescriptor(context: PDFContext): Promise<PDFRef> {
    this.fontStreamRef = await this.embedFontStream(context);

    const { scale } = this;
    const { italicAngle, ascent, descent, capHeight, xHeight } = this.font;
    const { minX, minY, maxX, maxY } = this.font.bbox;

    const fontDescriptor = context.obj({
      Type: 'FontDescriptor',
      FontName: this.baseFontName,
      Flags: deriveFontFlags(this.font),
      FontBBox: [minX * scale, minY * scale, maxX * scale, maxY * scale],
      ItalicAngle: italicAngle,
      Ascent: ascent * scale,
      Descent: descent * scale,
      CapHeight: (capHeight || ascent) * scale,
      XHeight: (xHeight || 0) * scale,

      // Not sure how to compute/find this, nor is anybody else really:
      // https://stackoverflow.com/questions/35485179/stemv-value-of-the-truetype-font
      StemV: 0,

      [this.isCFF() ? 'FontFile3' : 'FontFile2']: this.fontStreamRef,
    });

    return this.assignOrRegister(
      context,
      this.fontDescriptorRef,
      fontDescriptor,
    );
  }

  protected async serializeFont(): Promise<Uint8Array> {
    return this.fontData;
  }

  protected fontStreamNeedsRewrite(): boolean {
    return false;
  }

  protected async embedFontStream(context: PDFContext): Promise<PDFRef> {
    if (this.fontStreamRef && !this.fontStreamNeedsRewrite()) {
      return this.fontStreamRef;
    }
    const fontStream = context.flateStream(await this.serializeFont(), {
      Subtype: this.isCFF() ? 'CIDFontType0C' : undefined,
    });
    return this.assignOrRegister(context, this.fontStreamRef, fontStream);
  }

  protected embedUnicodeCmap(context: PDFContext): PDFRef {
    const cmap = createCmap(this.glyphCache.access(), this.glyphId.bind(this));
    const cmapStream = context.flateStream(cmap);
    return this.assignOrRegister(context, this.unicodeCMapRef, cmapStream);
  }

  private assignOrRegister(
    context: PDFContext,
    ref: PDFRef | undefined,
    object: PDFObject,
  ): PDFRef {
    if (ref) {
      context.assign(ref, object);
      return ref;
    }
    return context.register(object);
  }

  protected glyphId(glyph?: Glyph): number {
    return glyph ? glyph.id : -1;
  }

  protected computeWidths(): (number | number[])[] {
    const glyphs = this.glyphCache.access();
    if (glyphs.length === 0) return [];

    const widths: (number | number[])[] = [];
    let currSection: number[] = [];

    for (let idx = 0, len = glyphs.length; idx < len; idx++) {
      const currGlyph = glyphs[idx];
      const prevGlyph = glyphs[idx - 1];

      const currGlyphId = this.glyphId(currGlyph);
      const prevGlyphId = this.glyphId(prevGlyph);

      if (idx === 0) {
        widths.push(currGlyphId);
      } else if (currGlyphId - prevGlyphId !== 1) {
        widths.push(currSection);
        widths.push(currGlyphId);
        currSection = [];
      }

      currSection.push(currGlyph.advanceWidth * this.scale);
    }

    widths.push(currSection);

    return widths;
  }

  private encodedGlyphsSortedByCid = (): Glyph[] =>
    Array.from(this.encodedGlyphs.values()).sort(
      (a, b) => this.glyphId(a) - this.glyphId(b),
    );
}

export default CustomFontEmbedder;
