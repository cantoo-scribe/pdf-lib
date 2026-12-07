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
  PDFRef,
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
  });
});
