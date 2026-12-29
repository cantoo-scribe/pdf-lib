import {
  cmyk,
  ColorTypes,
  grayscale,
  PDFArray,
  PDFContentStream,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFPage,
  rgb,
  StandardFonts,
} from '../../src/index';

const contentsOf = (page: PDFPage) =>
  (page.node.Contents() as PDFArray)
    .asArray()
    .map((ref) =>
      (page.doc.context.lookup(ref) as PDFContentStream).getContentsString(),
    )
    .join('');

const colorSpacesOf = (page: PDFPage) =>
  page.node.Resources()!.lookup(PDFName.ColorSpace, PDFDict);

const separationNamed = (pdfDoc: PDFDocument, name: string) => {
  for (const [, obj] of pdfDoc.context.enumerateIndirectObjects()) {
    if (
      obj instanceof PDFArray &&
      obj.get(0) === PDFName.of('Separation') &&
      obj.get(1) === PDFName.of(name)
    ) {
      return obj;
    }
  }
  throw new Error(`Missing Separation color space ${name}`);
};

describe('embedSeparation', () => {
  it('rejects invalid names, alternates, and tints', async () => {
    const pdfDoc = await PDFDocument.create();
    const pantone = pdfDoc.embedSeparation('PANTONE 123 C', cmyk(0, 1, 1, 0));
    expect(() => pdfDoc.embedSeparation('', cmyk(0, 0, 0, 1))).toThrow();
    expect(() => pdfDoc.embedSeparation(' ', cmyk(0, 0, 0, 1))).toThrow();
    expect(() => pdfDoc.embedSeparation('Other', pantone.tint())).toThrow();
    expect(() =>
      pdfDoc.embedSeparation('Bad', { type: ColorTypes.RGB } as any),
    ).toThrow();
    expect(() =>
      pdfDoc.embedSeparation('Bad', {
        type: ColorTypes.RGB,
        red: 2,
        green: 0,
        blue: 0,
      } as any),
    ).toThrow();
    expect(() => pantone.tint(-0.1)).toThrow();
    expect(() => pantone.tint(1.1)).toThrow();
  });

  it('embeds paper-white C0 and defaults tint to 1', async () => {
    const pdfDoc = await PDFDocument.create();
    const rgbSpot = pdfDoc.embedSeparation('RgbSpot', rgb(1, 0.5, 0));
    pdfDoc.embedSeparation('GraySpot', grayscale(0.2));
    pdfDoc.embedSeparation('CmykSpot', cmyk(0, 0.22, 0.83, 0));

    const rgbSpace = separationNamed(pdfDoc, 'RgbSpot');
    const graySpace = separationNamed(pdfDoc, 'GraySpot');
    const cmykSpace = separationNamed(pdfDoc, 'CmykSpot');

    expect(rgbSpot.tint().tint).toBe(1);
    expect(rgbSpot.tint().type).toBe(ColorTypes.Separation);

    expect(rgbSpace.get(2)).toBe(PDFName.of('DeviceRGB'));
    expect(rgbSpace.get(3).toString()).toContain('/C0 [ 1 1 1 ]');
    expect(rgbSpace.get(3).toString()).toContain('/C1 [ 1 0.5 0 ]');

    expect(graySpace.get(2)).toBe(PDFName.of('DeviceGray'));
    expect(graySpace.get(3).toString()).toContain('/C0 [ 1 ]');

    expect(cmykSpace.get(2)).toBe(PDFName.of('DeviceCMYK'));
    expect(cmykSpace.get(3).toString()).toContain('/C0 [ 0 0 0 0 ]');
    expect(cmykSpace.get(3).toString()).toContain('/C1 [ 0 0.22 0.83 0 ]');
  });

  it('binds the color space once per page that paints it', async () => {
    const pdfDoc = await PDFDocument.create();
    const page1 = pdfDoc.addPage();
    const page2 = pdfDoc.addPage();
    const pantone = pdfDoc.embedSeparation(
      'PANTONE 123 C',
      cmyk(0, 0.22, 0.83, 0),
    );

    page1.drawRectangle({ width: 10, height: 10, color: pantone.tint(0.5) });
    page1.drawRectangle({ width: 10, height: 10, color: pantone.tint() });
    page2.drawRectangle({ width: 10, height: 10, color: pantone.tint(0.5) });

    expect(colorSpacesOf(page1).keys()).toHaveLength(1);
    expect(colorSpacesOf(page2).keys()).toHaveLength(1);
  });

  it('keeps a copied Separation color usable and omits empty ColorSpace', async () => {
    const pdfDoc = await PDFDocument.create();
    const rgbPage = pdfDoc.addPage();
    const spotPage = pdfDoc.addPage();
    const color = pdfDoc.embedSeparation('Spot', rgb(1, 0, 0)).tint();

    rgbPage.drawRectangle({ width: 10, height: 10, color: rgb(0, 1, 0) });
    spotPage.drawRectangle({
      width: 10,
      height: 10,
      color: { ...color },
    });

    expect(
      rgbPage.node.Resources()!.lookupMaybe(PDFName.ColorSpace, PDFDict),
    ).toBeUndefined();
    expect(colorSpacesOf(spotPage).keys()).toHaveLength(1);
  });

  it('selects the color space before setting the tint', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const font = pdfDoc.embedStandardFont(StandardFonts.Helvetica);
    const pantone = pdfDoc.embedSeparation(
      'PANTONE 123 C',
      cmyk(0, 0.22, 0.83, 0),
    );

    page.drawText('spot', { font, color: pantone.tint(0.5) });
    page.drawRectangle({ width: 10, height: 10, color: pantone.tint(0.5) });
    page.drawLine({
      start: { x: 0, y: 0 },
      end: { x: 10, y: 10 },
      color: pantone.tint(0.25),
    });
    page.drawRectangle({
      width: 10,
      height: 10,
      borderColor: pantone.tint(0.25),
      borderWidth: 1,
    });
    page.drawRectangle({ width: 10, height: 10, color: rgb(1, 0, 0) });

    const key = colorSpacesOf(page).keys()[0];
    const contents = contentsOf(page);
    expect(
      contents.match(new RegExp(`${key} cs\\n0.5 scn\\n`, 'g')),
    ).toHaveLength(2);
    expect(
      contents.match(new RegExp(`${key} CS\\n0.25 SCN\\n`, 'g')),
    ).toHaveLength(2);
    expect(contents).toContain('1 0 0 rg');
  });

  it('rejects a Separation handle that was not passed through tint()', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const pantone = pdfDoc.embedSeparation('Spot', rgb(1, 0, 0));
    expect(() => page.drawRectangle({ color: pantone as any })).toThrow(
      /Call tint\(\)/,
    );
  });

  it('rejects a Separation color from another document', async () => {
    const pdfDoc1 = await PDFDocument.create();
    const pdfDoc2 = await PDFDocument.create();
    const color = pdfDoc1.embedSeparation('Spot', rgb(1, 0, 0)).tint();
    expect(() => pdfDoc2.addPage().drawRectangle({ color })).toThrow();
  });

  it('saves the Separation color space', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const pantone = pdfDoc.embedSeparation(
      'PANTONE 123 C',
      cmyk(0, 0.22, 0.83, 0),
    );
    page.drawRectangle({ color: pantone.tint() });

    const savedDoc = await PDFDocument.load(await pdfDoc.save());
    const [[, colorSpaceRef]] = colorSpacesOf(savedDoc.getPage(0)).entries();
    const colorSpace = savedDoc.context.lookup(colorSpaceRef, PDFArray);
    expect(colorSpace.get(0)).toBe(PDFName.of('Separation'));
    expect(colorSpace.get(1)).toBe(PDFName.of('PANTONE 123 C'));
  });
});
