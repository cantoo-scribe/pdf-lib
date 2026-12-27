import { PDFDocument, PDFStream, StandardFonts, rgb } from '../../src/index';

describe('drawSvg fill and stroke', () => {
  /** The page content that drawing `body` inside an SVG root produces. */
  const draw = async (body: string, rootAttributes = '') => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage([100, 100]);
    page.setFont(await pdfDoc.embedFont(StandardFonts.Helvetica));
    page.setFontColor(rgb(0, 1, 1));
    page.drawSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" ${rootAttributes}>${body}</svg>`,
      { x: 0, y: 100, width: 100, height: 100 },
    );
    return (page.node.normalizedEntries().Contents?.asArray() ?? [])
      .map((ref) => pdfDoc.context.lookup(ref, PDFStream).getContentsString())
      .join('\n');
  };

  /** The painting operator (f, S or B) and the colors set for it. */
  const paint = async (body: string, rootAttributes?: string) => {
    const content = await draw(body, rootAttributes);
    return {
      operator: content.match(/^([fSB])$/m)?.[1],
      fill: content.match(/^(.+) rg$/m)?.[1],
      stroke: content.match(/^(.+) RG$/m)?.[1],
    };
  };

  const shapes = [
    ['path', 'd="M1 1h8v8H1z"'],
    ['rect', 'x="1" y="1" width="8" height="8"'],
    ['circle', 'cx="5" cy="5" r="4"'],
    ['ellipse', 'cx="5" cy="5" rx="4" ry="3"'],
  ];

  describe.each(shapes)('<%s>', (tag, geometry) => {
    it('is filled with black when no fill is set', async () => {
      expect(await paint(`<${tag} ${geometry}/>`)).toEqual({
        operator: 'f',
        fill: '0 0 0',
        stroke: undefined,
      });
    });

    it('inherits the fill of an ancestor', async () => {
      const body = `<g><${tag} ${geometry}/></g>`;
      expect(await paint(body, 'fill="#f00"')).toEqual({
        operator: 'f',
        fill: '1 0 0',
        stroke: undefined,
      });
    });

    it.each(['none', 'transparent'])(
      'is not filled when fill="%s" overrides an inherited fill',
      async (fill) => {
        const body = `<${tag} ${geometry} fill="${fill}" stroke="#00f" stroke-width="1"/>`;
        expect(await paint(body, 'fill="#f00"')).toEqual({
          operator: 'S',
          fill: undefined,
          stroke: '0 0 1',
        });
      },
    );

    it('inherits fill="none"', async () => {
      const body = `<g fill="none" stroke="#00f" stroke-width="1"><${tag} ${geometry}/></g>`;
      expect(await paint(body, 'fill="#f00"')).toEqual({
        operator: 'S',
        fill: undefined,
        stroke: '0 0 1',
      });
    });

    it('can set a fill again below fill="none"', async () => {
      const body = `<${tag} ${geometry} style="fill:#0f0"/>`;
      expect(await paint(body, 'fill="none"')).toEqual({
        operator: 'f',
        fill: '0 1 0',
        stroke: undefined,
      });
    });

    it('is not stroked when stroke="none" overrides an inherited stroke', async () => {
      const body = `<${tag} ${geometry} stroke="none"/>`;
      expect(
        await paint(body, 'fill="#f00" stroke="#00f" stroke-width="1"'),
      ).toEqual({ operator: 'f', fill: '1 0 0', stroke: undefined });
    });

    it('paints nothing when both are "none"', async () => {
      const body = `<${tag} ${geometry} fill="none" stroke="none"/>`;
      const { operator } = await paint(body, 'fill="#f00" stroke="#00f"');
      expect(operator).toBeUndefined();
    });
  });

  it('does not draw a <line> with stroke="none"', async () => {
    const line = (attributes: string) =>
      `<line x1="1" y1="1" x2="9" y2="9" ${attributes}/>`;
    const root = 'stroke="#00f" stroke-width="1"';
    expect((await paint(line(''), root)).operator).toBe('S');
    expect((await paint(line('stroke="none"'), root)).operator).toBeUndefined();
  });

  describe('<text>', () => {
    const text = (attributes = '') =>
      `<text x="1" y="5" font-size="3" ${attributes}>Hi</text>`;

    it('keeps the font color of the page when no fill is set', async () => {
      expect((await paint(text())).fill).toBe('0 1 1');
    });

    it('is not drawn when fill="none" overrides an inherited fill', async () => {
      expect(await draw(text(), 'fill="#f00"')).toMatch(/ Tj$/m);
      expect(await draw(text('fill="none"'), 'fill="#f00"')).not.toMatch(
        / Tj$/m,
      );
    });
  });
});
