import fs from 'fs';
import {
  OverprintMode,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFPage,
  PDFRawStream,
  PDFStream,
  StandardFonts,
  cmyk,
  decodePDFRawStream,
} from '../../src/index';

const birdPng = fs.readFileSync('assets/images/greyscale_bird.png');
const simplePDF = fs.readFileSync('assets/pdfs/simple.pdf');

const OP = PDFName.of('OP');
const op = PDFName.of('op');
const OPM = PDFName.of('OPM');

const graphicsStatesOf = (page: PDFPage) => {
  const ExtGState = page.node
    .Resources()!
    .lookupMaybe(PDFName.of('ExtGState'), PDFDict);
  return (ExtGState?.values() ?? []).map((gs) =>
    page.doc.context.lookup(gs, PDFDict),
  );
};

const resourceKeysOf = (page: PDFPage, name: string) => {
  const dict = page.node.Resources()?.lookupMaybe(PDFName.of(name), PDFDict);
  return (dict?.keys() ?? []).map((key) => key.toString());
};

const contentOf = (page: PDFPage) =>
  (page.node.normalizedEntries().Contents?.asArray() ?? [])
    .map((ref) => {
      const stream = page.doc.context.lookup(ref, PDFStream);
      if (stream instanceof PDFRawStream) {
        return Buffer.from(decodePDFRawStream(stream).decode()).toString();
      }
      return stream.getContentsString();
    })
    .join('\n');

describe('overprint', () => {
  const draws: [string, (page: PDFPage, options: any) => Promise<void>][] = [
    [
      'drawText',
      async (page, options) => {
        const font = page.doc.embedStandardFont(StandardFonts.Helvetica);
        page.drawText('overprint', {
          font,
          color: cmyk(0, 0, 0, 1),
          ...options,
        });
      },
    ],
    [
      'drawImage',
      async (page, options) =>
        page.drawImage(await page.doc.embedPng(birdPng), options),
    ],
    [
      'drawPage',
      async (page, options) => {
        const [embeddedPage] = await page.doc.embedPdf(simplePDF);
        page.drawPage(embeddedPage, options);
      },
    ],
    [
      'drawSvgPath',
      async (page, options) => page.drawSvgPath('M 0,0 L 10,10', options),
    ],
    [
      'drawLine',
      async (page, options) =>
        page.drawLine({
          start: { x: 0, y: 0 },
          end: { x: 10, y: 10 },
          ...options,
        }),
    ],
    ['drawRectangle', async (page, options) => page.drawRectangle(options)],
    ['drawSquare', async (page, options) => page.drawSquare(options)],
    ['drawEllipse', async (page, options) => page.drawEllipse(options)],
    ['drawCircle', async (page, options) => page.drawCircle(options)],
    [
      'drawSvg',
      async (page, options) =>
        page.drawSvg(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="black"/></svg>',
          options,
        ),
    ],
  ];

  const shapeDraws = draws.filter(([name]) =>
    [
      'drawSvgPath',
      'drawRectangle',
      'drawSquare',
      'drawEllipse',
      'drawCircle',
      'drawSvg',
    ].includes(name),
  );

  it.each(draws)(
    '%s writes OP, op and OPM 1, and applies the graphics state',
    async (_name, draw) => {
      const pdfDoc = await PDFDocument.create();
      const page = pdfDoc.addPage();

      await draw(page, { overprint: true });

      const [graphicsState] = graphicsStatesOf(page);
      expect(graphicsState.get(OP)).toBe(PDFBool.True);
      expect(graphicsState.get(op)).toBe(PDFBool.True);
      expect(graphicsState.lookup(OPM, PDFNumber).asNumber()).toBe(
        OverprintMode.NonZero,
      );
      expect(contentOf(page)).toMatch(/\/GS\S+ gs/);
    },
  );

  it.each(draws)(
    '%s does not add a graphics state without overprint options',
    async (_name, draw) => {
      const pdfDoc = await PDFDocument.create();
      const page = pdfDoc.addPage();

      await draw(page, {});

      expect(graphicsStatesOf(page)).toEqual([]);
    },
  );

  it.each(draws)(
    '%s writes OP and op false without forcing OPM',
    async (_name, draw) => {
      const pdfDoc = await PDFDocument.create();
      const page = pdfDoc.addPage();

      await draw(page, { overprint: false });

      const [graphicsState] = graphicsStatesOf(page);
      expect(graphicsState.get(OP)).toBe(PDFBool.False);
      expect(graphicsState.get(op)).toBe(PDFBool.False);
      expect(graphicsState.has(OPM)).toBe(false);
    },
  );

  it.each(draws)(
    '%s honours an explicit overprintMode of 0',
    async (_name, draw) => {
      const pdfDoc = await PDFDocument.create();
      const page = pdfDoc.addPage();

      await draw(page, {
        overprint: true,
        overprintMode: OverprintMode.Overwrite,
      });

      const [graphicsState] = graphicsStatesOf(page);
      expect(graphicsState.lookup(OPM, PDFNumber).asNumber()).toBe(
        OverprintMode.Overwrite,
      );
    },
  );

  it.each(draws)(
    '%s rejects a non boolean overprint option',
    async (_name, draw) => {
      const pdfDoc = await PDFDocument.create();
      const page = pdfDoc.addPage();

      await expect(draw(page, { overprint: 'yes' })).rejects.toThrow();
    },
  );

  it.each(draws)('%s rejects an invalid overprintMode', async (_name, draw) => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();

    await expect(draw(page, { overprintMode: 2 })).rejects.toThrow();
    await expect(draw(page, { overprintMode: 'NonZero' })).rejects.toThrow();
  });

  it.each(draws)(
    '%s leaves page resources unchanged when overprint options are invalid',
    async (_name, draw) => {
      const pdfDoc = await PDFDocument.create();
      const page = pdfDoc.addPage();

      await expect(draw(page, { overprint: 'yes' })).rejects.toThrow();
      await expect(draw(page, { overprintMode: 'NonZero' })).rejects.toThrow();

      expect(resourceKeysOf(page, 'Font')).toEqual([]);
      expect(resourceKeysOf(page, 'XObject')).toEqual([]);
      expect(graphicsStatesOf(page)).toEqual([]);
      expect(page.node.Contents()).toBeUndefined();
    },
  );

  it.each(draws)(
    '%s ignores overprintMode when overprint is not enabled',
    async (_name, draw) => {
      const pdfDoc = await PDFDocument.create();
      const page = pdfDoc.addPage();

      await draw(page, { overprintMode: OverprintMode.NonZero });

      expect(graphicsStatesOf(page)).toEqual([]);
    },
  );

  it.each(shapeDraws)(
    '%s can overprint the stroke without overprinting the fill',
    async (_name, draw) => {
      const pdfDoc = await PDFDocument.create();
      const page = pdfDoc.addPage();

      await draw(page, { borderOverprint: true });

      const [graphicsState] = graphicsStatesOf(page);
      expect(graphicsState.get(OP)).toBe(PDFBool.True);
      expect(graphicsState.get(op)).toBe(PDFBool.False);
      expect(graphicsState.lookup(OPM, PDFNumber).asNumber()).toBe(
        OverprintMode.NonZero,
      );
    },
  );

  it.each(shapeDraws)(
    '%s can overprint the fill without overprinting the stroke',
    async (_name, draw) => {
      const pdfDoc = await PDFDocument.create();
      const page = pdfDoc.addPage();

      await draw(page, { overprint: true, borderOverprint: false });

      const [graphicsState] = graphicsStatesOf(page);
      expect(graphicsState.get(OP)).toBe(PDFBool.False);
      expect(graphicsState.get(op)).toBe(PDFBool.True);
    },
  );

  it.each(shapeDraws)(
    '%s rejects a non boolean borderOverprint option',
    async (_name, draw) => {
      const pdfDoc = await PDFDocument.create();
      const page = pdfDoc.addPage();

      await expect(draw(page, { borderOverprint: 'yes' })).rejects.toThrow();
    },
  );

  it('drawText keeps the current font when overprint options are invalid', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const helvetica = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const times = await pdfDoc.embedFont(StandardFonts.TimesRoman);
    page.setFont(helvetica);

    expect(() =>
      page.drawText('x', { font: times, overprintMode: 'NonZero' as any }),
    ).toThrow();

    expect(page.getFont()[0]).toBe(helvetica);
  });

  it('keeps overprint graphics state after save and reload', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    page.drawText('Black text', {
      color: cmyk(0, 0, 0, 1),
      overprint: true,
    });

    const reloaded = await PDFDocument.load(await pdfDoc.save());
    const [graphicsState] = graphicsStatesOf(reloaded.getPage(0));
    expect(graphicsState.get(OP)).toBe(PDFBool.True);
    expect(graphicsState.get(op)).toBe(PDFBool.True);
    expect(graphicsState.lookup(OPM, PDFNumber).asNumber()).toBe(
      OverprintMode.NonZero,
    );
    expect(contentOf(reloaded.getPage(0))).toMatch(/\/GS\S+ gs/);
  });

  it('leaves opacity graphics state unchanged when overprint is omitted', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    page.drawRectangle({ opacity: 0.5 });

    const [graphicsState] = graphicsStatesOf(page);
    expect(graphicsState.has(OP)).toBe(false);
    expect(graphicsState.has(op)).toBe(false);
    expect(graphicsState.has(OPM)).toBe(false);
  });

  it('writes opacity and overprint on the same graphics state', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    page.drawRectangle({ opacity: 0.5, overprint: true });

    const [graphicsState] = graphicsStatesOf(page);
    expect(graphicsState.lookup(PDFName.of('ca'), PDFNumber).asNumber()).toBe(
      0.5,
    );
    expect(graphicsState.get(OP)).toBe(PDFBool.True);
    expect(graphicsState.get(op)).toBe(PDFBool.True);
    expect(graphicsState.lookup(OPM, PDFNumber).asNumber()).toBe(
      OverprintMode.NonZero,
    );
  });

  it.each([
    [
      'line',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><line x1="0" y1="0" x2="10" y2="10" stroke="black"/></svg>',
    ],
    [
      'text',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text x="0" y="8" font-size="8">A</text></svg>',
    ],
  ])('drawSvg forwards overprint to SVG %s elements', async (_name, svg) => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    page.drawSvg(svg, { overprint: true });

    const [graphicsState] = graphicsStatesOf(page);
    expect(graphicsState.get(OP)).toBe(PDFBool.True);
    expect(graphicsState.get(op)).toBe(PDFBool.True);
    expect(contentOf(page)).toMatch(/\/GS\S+ gs/);
  });

  it('drawSvg forwards overprint to SVG image elements', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const href = `data:image/png;base64,${birdPng.toString('base64')}`;
    const svg = await pdfDoc.embedSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><image href="${href}" width="10" height="10"/></svg>`,
    );
    page.drawSvg(svg, { overprint: true });

    const [graphicsState] = graphicsStatesOf(page);
    expect(graphicsState.get(OP)).toBe(PDFBool.True);
    expect(graphicsState.get(op)).toBe(PDFBool.True);
    expect(contentOf(page)).toMatch(/\/GS\S+ gs/);
  });
});
