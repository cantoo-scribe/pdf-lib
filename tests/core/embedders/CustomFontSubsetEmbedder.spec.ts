import fontkit from '@cantoo/fontkit';
import fs from 'fs';

import { asUint8Array } from '../../asUint8Array';

import {
  CustomFontSubsetEmbedder,
  PDFContext,
  PDFDict,
  PDFHexString,
} from '../../../src/index';

const ubuntuFont = asUint8Array(
  fs.readFileSync('./assets/fonts/ubuntu/Ubuntu-R.ttf'),
);

describe('CustomFontSubsetEmbedder', () => {
  it('can be constructed with CustomFontSubsetEmbedder.for(...)', async () => {
    const embedder = await CustomFontSubsetEmbedder.for(fontkit, ubuntuFont);
    expect(embedder).toBeInstanceOf(CustomFontSubsetEmbedder);
  });

  it('can embed standard font dictionaries into PDFContexts', async () => {
    const context = PDFContext.create();
    const embedder = await CustomFontSubsetEmbedder.for(fontkit, ubuntuFont);

    expect(context.enumerateIndirectObjects().length).toBe(0);
    const ref = await embedder.embedIntoContext(context);
    expect(context.enumerateIndirectObjects().length).toBe(5);
    expect(context.lookup(ref)).toBeInstanceOf(PDFDict);
  });

  it('can encode text strings into PDFHexString objects', async () => {
    const text = 'Stuff and thingz!';
    const hexCodes =
      '00010002000300040005000600070008000500020009000A0007000B000C000D';
    const embedder = await CustomFontSubsetEmbedder.for(fontkit, ubuntuFont);

    expect(embedder.encodeText(text)).toBeInstanceOf(PDFHexString);
    expect(String(embedder.encodeText(text))).toBe(
      String(PDFHexString.of(hexCodes)),
    );
  });

  it('can measure the width of text strings at the given font size', async () => {
    const text = 'Stuff and thingz!';
    const embedder = await CustomFontSubsetEmbedder.for(fontkit, ubuntuFont);
    expect(embedder.widthOfTextAtSize(text, 12)).toBe(90.672);
    expect(embedder.widthOfTextAtSize(text, 24)).toBe(181.344);
  });

  it('can measure the height of the font at the given size', async () => {
    const embedder = await CustomFontSubsetEmbedder.for(fontkit, ubuntuFont);
    expect(embedder.heightOfFontAtSize(12)).toBeCloseTo(13.452);
    expect(embedder.heightOfFontAtSize(24)).toBeCloseTo(26.904);
  });

  it('can measure the size of the font at a given height', async () => {
    const embedder = await CustomFontSubsetEmbedder.for(fontkit, ubuntuFont);
    expect(embedder.sizeOfFontAtHeight(12)).toBeCloseTo(10.705);
    expect(embedder.sizeOfFontAtHeight(24)).toBeCloseTo(21.409);
  });

  it('updates subset widths on a later embed when new glyphs are encoded', async () => {
    const embedder = await CustomFontSubsetEmbedder.for(fontkit, ubuntuFont);
    const context = PDFContext.create();
    const ref = await embedder.embedIntoContext(context);
    embedder.encodeText('A');
    await embedder.embedIntoContext(context, ref);
    const objectCountAfterFirst = context.enumerateIndirectObjects().length;

    embedder.encodeText('Z');
    expect(embedder.needsReembed()).toBe(true);
    await embedder.embedIntoContext(context, ref);

    expect(context.enumerateIndirectObjects().length).toBe(
      objectCountAfterFirst,
    );
    expect(embedder.needsReembed()).toBe(false);
  });
});
