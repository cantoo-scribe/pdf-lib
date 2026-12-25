import {
  Font,
  Fontkit,
  Glyph,
  Subset,
  TypeFeatures,
  asFont,
} from '../../types/fontkit';

import CustomFontEmbedder from './CustomFontEmbedder';
import { mergeUint8Arrays } from '../../utils';

/**
 * A note of thanks to the developers of https://github.com/foliojs/pdfkit, as
 * this class borrows from:
 *   https://github.com/devongovett/pdfkit/blob/e71edab0dd4657b5a767804ba86c94c58d01fbca/lib/image/jpeg.coffee
 */
class CustomFontSubsetEmbedder extends CustomFontEmbedder {
  static async for(
    fontkit: Fontkit,
    fontData: Uint8Array,
    customFontName?: string,
    fontFeatures?: TypeFeatures,
    postscriptName?: string,
  ) {
    const font = asFont(await fontkit.create(fontData, postscriptName));
    return new CustomFontSubsetEmbedder(
      font,
      fontData,
      customFontName,
      fontFeatures,
    );
  }

  private readonly subset: Subset;
  private readonly glyphIdMap: Map<number, number>;

  private constructor(
    font: Font,
    fontData: Uint8Array,
    customFontName?: string,
    fontFeatures?: TypeFeatures,
  ) {
    super(font, fontData, customFontName, fontFeatures);

    this.subset = this.font.createSubset();
    this.glyphIdMap = new Map();
  }

  protected encodeGlyphId(glyph: Glyph): number {
    const included = this.subset.includeGlyph(glyph);
    if (typeof included !== 'number') {
      throw new Error(
        'fontkit subset.includeGlyph() must return a glyph id (number)',
      );
    }
    this.glyphIdMap.set(glyph.id, included);
    return included;
  }

  protected isCFF(): boolean {
    return (this.subset as any).cff;
  }

  protected glyphId(glyph?: Glyph): number {
    return glyph ? this.glyphIdMap.get(glyph.id)! : -1;
  }

  protected fontStreamNeedsRewrite(): boolean {
    return true;
  }

  protected serializeFont(): Promise<Uint8Array> {
    // `@cantoo/fontkit` / upstream fontkit v2+ expose sync `encode()`;
    // `@pdf-lib/fontkit` uses Node-style `encodeStream()`.
    if (typeof this.subset.encode === 'function') {
      return Promise.resolve(this.subset.encode());
    }

    return new Promise((resolve, reject) => {
      if (typeof this.subset.encodeStream !== 'function') {
        reject(
          new Error(
            'Registered fontkit subsetter must provide encode() or encodeStream()',
          ),
        );
        return;
      }

      const parts: Uint8Array[] = [];
      this.subset
        .encodeStream()
        .on('data', (bytes) => parts.push(bytes))
        .on('end', () => resolve(mergeUint8Arrays(parts)))
        .on('error' as any, (err) => reject(err));
    });
  }
}

export default CustomFontSubsetEmbedder;
