import fontkit from '@cantoo/fontkit';
import fs from 'fs';

import { asUint8Array } from '../../asUint8Array';

import {
  CustomFontEmbedder,
  PDFArray,
  PDFContext,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  decodePDFRawStream,
} from '../../../src/index';
import type { Fontkit } from '../../../src/types/fontkit';

const ubuntuFont = asUint8Array(
  fs.readFileSync('./assets/fonts/ubuntu/Ubuntu-R.ttf'),
);

describe('CustomFontEmbedder', () => {
  it('can be constructed with CustomFontEmbedder.for(...)', async () => {
    const embedder = await CustomFontEmbedder.for(fontkit, ubuntuFont);
    expect(embedder).toBeInstanceOf(CustomFontEmbedder);
  });

  it("exposes the font's name", async () => {
    const embedder = await CustomFontEmbedder.for(fontkit, ubuntuFont);
    expect(embedder.fontName).toBe('Ubuntu');
  });

  it('can set a custom font name', async () => {
    const customName = 'abc123';
    const embedder = await CustomFontEmbedder.for(
      fontkit,
      ubuntuFont,
      customName,
    );
    expect(embedder.customName).toBe(customName);
  });

  it('can embed font dictionaries into PDFContexts without a predefined ref', async () => {
    const context = PDFContext.create();
    const embedder = await CustomFontEmbedder.for(fontkit, ubuntuFont);

    expect(context.enumerateIndirectObjects().length).toBe(0);
    const ref = await embedder.embedIntoContext(context);
    expect(context.enumerateIndirectObjects().length).toBe(5);
    expect(context.lookup(ref)).toBeInstanceOf(PDFDict);
  });

  it('can embed font dictionaries into PDFContexts with a predefined ref', async () => {
    const context = PDFContext.create();
    const predefinedRef = PDFRef.of(9999);
    const embedder = await CustomFontEmbedder.for(fontkit, ubuntuFont);

    expect(context.enumerateIndirectObjects().length).toBe(0);
    const ref = await embedder.embedIntoContext(context, predefinedRef);
    expect(context.enumerateIndirectObjects().length).toBe(5);
    expect(context.lookup(predefinedRef)).toBeInstanceOf(PDFDict);
    expect(ref).toBe(predefinedRef);
  });

  it('can encode text strings into PDFHexString objects', async () => {
    const text = 'Stuff and thingz!';
    const hexCodes =
      '00360057005801AA000300440051004700030057004B004C0051004A005D0004';
    const embedder = await CustomFontEmbedder.for(fontkit, ubuntuFont);

    expect(embedder.encodeText(text)).toBeInstanceOf(PDFHexString);
    expect(String(embedder.encodeText(text))).toBe(
      String(PDFHexString.of(hexCodes)),
    );
  });

  it('can measure the width of text strings at the given font size', async () => {
    const text = 'Stuff and thingz!';
    const embedder = await CustomFontEmbedder.for(fontkit, ubuntuFont);
    expect(embedder.widthOfTextAtSize(text, 12)).toBe(90.672);
    expect(embedder.widthOfTextAtSize(text, 24)).toBe(181.344);
  });

  it('can measure the height of the font at the given size', async () => {
    const embedder = await CustomFontEmbedder.for(fontkit, ubuntuFont);
    expect(embedder.heightOfFontAtSize(12)).toBeCloseTo(13.452);
    expect(embedder.heightOfFontAtSize(24)).toBeCloseTo(26.904);
  });

  it('can measure the size of the font at a given height', async () => {
    const embedder = await CustomFontEmbedder.for(fontkit, ubuntuFont);
    expect(embedder.sizeOfFontAtHeight(12)).toBeCloseTo(10.705);
    expect(embedder.sizeOfFontAtHeight(24)).toBeCloseTo(21.409);
  });

  // Many fonts (and most subsetted webfonts) reach their ligatures only
  // through GSUB, with no cmap entry. This fontkit drops U+FB01 and U+FB02
  // from Ubuntu's cmap, so its "f_i" and "f_l" glyphs become such glyphs.
  const fontkitWithoutLigatureCodePoints: Fontkit = {
    create(data) {
      const font = fontkit.create(data) as any;
      const characterSet = font.characterSet.filter(
        (cp: number) => cp !== 0xfb01 && cp !== 0xfb02,
      );
      Object.defineProperty(font, 'characterSet', { value: characterSet });
      return font;
    },
  };

  // CID -> width, read back from the CIDFont's /W array.
  const widthsOf = (context: PDFContext, fontRef: PDFRef) => {
    const type0 = context.lookup(fontRef, PDFDict);
    const descendants = type0.lookup(PDFName.of('DescendantFonts'), PDFArray);
    const cidFont = context.lookup(descendants.get(0), PDFDict);
    const w = cidFont.lookup(PDFName.of('W'), PDFArray);
    const num = (o: unknown) =>
      (context.lookup(o as PDFRef) as PDFNumber).asNumber();
    const widths = new Map<number, number>();
    for (let i = 0; i < w.size(); i += 2) {
      const first = num(w.get(i));
      const run = context.lookup(w.get(i + 1), PDFArray);
      for (let j = 0; j < run.size(); j++) {
        widths.set(first + j, num(run.get(j)));
      }
    }
    return widths;
  };

  it('writes a width for an encoded glyph that has no code point', async () => {
    const embedder = await CustomFontEmbedder.for(
      fontkitWithoutLigatureCodePoints,
      ubuntuFont,
    );
    const { glyphs } = embedder.font.layout('fi');
    expect(glyphs.length).toBe(1);
    const [ligature] = glyphs;
    expect(embedder.font.characterSet).not.toContain(0xfb01);

    embedder.encodeText('first');
    const context = PDFContext.create();
    const ref = await embedder.embedIntoContext(context);

    // Without an entry the viewer falls back to the default width of 1000
    // units, and "first" draws as "fi rst".
    expect(widthsOf(context, ref).get(ligature.id)).toBeCloseTo(
      ligature.advanceWidth * embedder.scale,
    );

    const type0 = context.lookup(ref, PDFDict);
    const cmapStream = context.lookup(
      type0.get(PDFName.of('ToUnicode')) as PDFRef,
    );
    expect(cmapStream).toBeInstanceOf(PDFRawStream);
    const cmap = Buffer.from(
      decodePDFRawStream(cmapStream as PDFRawStream).decode(),
    ).toString('latin1');
    const ligatureHex = ligature.id.toString(16).toUpperCase().padStart(4, '0');
    const unicodeHex = ligature.codePoints
      .map((codePoint) => codePoint.toString(16).toUpperCase().padStart(4, '0'))
      .join('');
    expect(cmap).toContain(`<${ligatureHex}> <${unicodeHex}>`);
  });

  it('writes /W and ToUnicode only for glyphs that were encoded', async () => {
    const embedder = await CustomFontEmbedder.for(fontkit, ubuntuFont);
    const encoded = embedder.font.layout('A').glyphs[0];
    const unused = embedder.font.layout('Z').glyphs[0];

    embedder.encodeText('A');
    const context = PDFContext.create();
    const ref = await embedder.embedIntoContext(context);
    const widths = widthsOf(context, ref);

    expect(widths.get(encoded.id)).toBeCloseTo(
      encoded.advanceWidth * embedder.scale,
    );
    expect(widths.has(unused.id)).toBe(false);

    const type0 = context.lookup(ref, PDFDict);
    const cmapStream = context.lookup(
      type0.get(PDFName.of('ToUnicode')) as PDFRef,
    );
    expect(cmapStream).toBeInstanceOf(PDFRawStream);
    const cmap = Buffer.from(
      decodePDFRawStream(cmapStream as PDFRawStream).decode(),
    ).toString('latin1');
    const encodedHex = encoded.id.toString(16).toUpperCase().padStart(4, '0');
    const unusedHex = unused.id.toString(16).toUpperCase().padStart(4, '0');
    expect(cmap).toContain(`<${encodedHex}> <0041>`);
    expect(cmap).not.toContain(`<${unusedHex}> `);
  });

  it('updates /W on a later embed when new glyphs are encoded', async () => {
    const embedder = await CustomFontEmbedder.for(fontkit, ubuntuFont);
    const first = embedder.font.layout('A').glyphs[0];
    const second = embedder.font.layout('Z').glyphs[0];
    const context = PDFContext.create();
    const ref = PDFRef.of(9999);

    embedder.encodeText('A');
    await embedder.embedIntoContext(context, ref);
    const objectCountAfterFirst = context.enumerateIndirectObjects().length;
    expect(widthsOf(context, ref).has(second.id)).toBe(false);

    embedder.encodeText('Z');
    expect(embedder.needsReembed()).toBe(true);
    await embedder.embedIntoContext(context, ref);

    expect(context.enumerateIndirectObjects().length).toBe(
      objectCountAfterFirst,
    );
    expect(widthsOf(context, ref).get(first.id)).toBeCloseTo(
      first.advanceWidth * embedder.scale,
    );
    expect(widthsOf(context, ref).get(second.id)).toBeCloseTo(
      second.advanceWidth * embedder.scale,
    );
    expect(embedder.needsReembed()).toBe(false);
  });
});
