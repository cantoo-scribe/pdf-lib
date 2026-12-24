import { PDFStream, PDFDocument } from '../../src/index';

describe('PDFPage.drawSvg', () => {
  const draw = async (element: string) => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([100, 100]);
    page.drawSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${element}</svg>`,
      { x: 0, y: 100, width: 100, height: 100 },
    );
    return (page.node.normalizedEntries().Contents?.asArray() ?? [])
      .map((ref) => doc.context.lookup(ref, PDFStream).getContentsString())
      .join('');
  };

  const points = '1,1 9,1 9,9';
  const geometry = '1 1 m\n9 1 l\n9 9 l\n';

  it.each([
    ['fill="none" stroke="blue"', 'S'],
    ['fill="red"', 'f'],
    ['fill="red" stroke="blue"', 'B'],
  ])('paints an open polyline with %s', async (style, operator) => {
    const content = await draw(`<polyline points="${points}" ${style}/>`);
    expect(content).toContain(`\n${geometry}${operator}\n`);
  });

  it('accepts tabs and newlines between polyline points', async () => {
    const content = await draw(
      '<polyline points="1,1\t9,1\n9,9" fill="none" stroke="blue"/>',
    );
    expect(content).toContain(`\n${geometry}S\n`);
  });

  it('still closes and strokes a polygon', async () => {
    const content = await draw(
      `<polygon points="${points}" fill="none" stroke="blue"/>`,
    );
    expect(content).toContain(`\n${geometry}h\nS\n`);
  });

  it.each(['points=""', ''])(
    'does not draw a polyline without points (%s)',
    async (attribute) => {
      expect(await draw(`<polyline ${attribute} stroke="blue"/>`)).toBe('');
    },
  );
});
