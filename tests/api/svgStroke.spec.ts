import { PDFDocument, PDFStream } from '../../src/index';

describe('drawSvg stroke width', () => {
  /** The line width and the painting operator of a shape, or `undefined` for each that is missing. */
  const paint = async (element: string) => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([100, 100]);
    page.drawSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${element}</svg>`,
      { x: 0, y: 100, width: 100, height: 100 },
    );
    const content = (page.node.normalizedEntries().Contents?.asArray() ?? [])
      .map((ref) => doc.context.lookup(ref, PDFStream).getContentsString())
      .join('');
    return {
      width: content.match(/^(\S+) w$/m)?.[1],
      operator: content.match(/^([fSB])$/m)?.[1],
    };
  };

  const shapes = [
    ['path', 'd="M1 1h8v8H1z"'],
    ['line', 'x1="1" y1="1" x2="9" y2="9"'],
    ['rect', 'x="1" y="1" width="8" height="8"'],
    ['circle', 'cx="5" cy="5" r="4"'],
    ['ellipse', 'cx="5" cy="5" rx="4" ry="3"'],
  ];

  it.each(shapes)(
    'strokes <%s> with a width of 1 by default',
    async (tag, geometry) => {
      const element = `<${tag} ${geometry} fill="none" stroke="blue"/>`;
      expect(await paint(element)).toEqual({ width: '1', operator: 'S' });
    },
  );

  it.each(shapes)(
    'strokes <%s> with an inherited width',
    async (tag, geometry) => {
      const element = `<g stroke-width="2"><${tag} ${geometry} fill="none" stroke="blue"/></g>`;
      expect(await paint(element)).toEqual({ width: '2', operator: 'S' });
    },
  );

  it.each(shapes)(
    'does not stroke <%s> with a width of 0',
    async (tag, geometry) => {
      const element = `<${tag} ${geometry} fill="none" stroke="blue" stroke-width="0"/>`;
      expect((await paint(element)).operator).toBeUndefined();
    },
  );

  it.each(shapes.filter(([tag]) => tag !== 'line'))(
    'only fills <%s> without a stroke',
    async (tag, geometry) => {
      const { operator } = await paint(`<${tag} ${geometry} fill="red"/>`);
      expect(operator).toBe('f');
    },
  );
});
