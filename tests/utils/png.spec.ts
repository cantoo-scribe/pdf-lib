import { deflateSync } from 'zlib';

import { PNG } from '../../src/utils/png';

const chunk = (type: string, data: ArrayLike<number>) => [
  ...[24, 16, 8, 0].map((shift) => (data.length >>> shift) & 255),
  ...Array.from(type, (c) => c.charCodeAt(0)),
  ...Array.from(data),
  ...[0, 0, 0, 0], // CRC, which the decoder doesn't check
];

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const [pa, pb, pc] = [a, b, c].map((v) => Math.abs(p - v));
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
};

/** Encode 8-bit RGB pixels as an Adam7 interlaced PNG, with one filter for every row. */
const interlacedPng = (
  rgb: Uint8Array,
  width: number,
  height: number,
  filter: number,
) => {
  // [first row, first column, row step, column step] of each pass
  const passes = [
    [0, 0, 8, 8],
    [0, 4, 8, 8],
    [4, 0, 8, 4],
    [0, 2, 4, 4],
    [2, 0, 4, 2],
    [0, 1, 2, 2],
    [1, 0, 2, 1],
  ];
  const bytes: number[] = [];
  for (const [firstRow, firstCol, rowStep, colStep] of passes) {
    if (firstCol >= width) continue;
    let above: number[] = [];
    for (let row = firstRow; row < height; row += rowStep) {
      const line: number[] = [];
      for (let col = firstCol; col < width; col += colStep) {
        const i = (row * width + col) * 3;
        line.push(...rgb.subarray(i, i + 3));
      }
      bytes.push(filter);
      line.forEach((value, x) => {
        const [a, b, c] = [line[x - 3], above[x], above[x - 3]].map(
          (v) => v ?? 0,
        );
        const predicted = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter];
        bytes.push((value - predicted) & 255);
      });
      above = line;
    }
  }
  return new Uint8Array([
    ...[137, 80, 78, 71, 13, 10, 26, 10],
    ...chunk('IHDR', [0, 0, 0, width, 0, 0, 0, height, 8, 2, 0, 0, 1]),
    ...chunk('IDAT', deflateSync(new Uint8Array(bytes))),
    ...chunk('IEND', []),
  ]);
};

describe('PNG', () => {
  it('can load images with alpha values greater than 1', () => {
    // This Uint8Array contains a PNG image composed of a single pixel. It was
    // generated with the following code in a browser:
    // ```
    // const ctx = c.getContext('2d');
    // ctx.fillStyle = 'rgba(255, 120, 80, 0.5)';
    // ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    // ```
    // The pixel has the following values: R=255, G=120, B=80, A=128
    //
    // prettier-ignore
    const input = new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1,
      0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84,
      24, 87, 99, 248, 95, 17, 208, 0, 0, 6, 137, 2, 72, 25, 58, 220, 62, 0, 0,
      0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ]);

    const pngImage = PNG.load(input);

    expect(pngImage.rgbChannel).toEqual(new Uint8Array([255, 120, 80]));
    expect(pngImage.alphaChannel).toEqual(new Uint8Array([128]));
  });

  it('can load images from a Uint8Array with a non-zero byte offset', () => {
    // prettier-ignore
    const input = new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1,
      0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84,
      24, 87, 99, 248, 95, 17, 208, 0, 0, 6, 137, 2, 72, 25, 58, 220, 62, 0, 0,
      0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ]);
    const padded = new Uint8Array(input.length + 3);
    padded.set([0, 1, 2]);
    padded.set(input, 3);
    const pngImage = PNG.load(padded.subarray(3));

    expect(pngImage.rgbChannel).toEqual(new Uint8Array([255, 120, 80]));
    expect(pngImage.alphaChannel).toEqual(new Uint8Array([128]));
  });

  it.each([
    ['None', 0],
    ['Sub', 1],
    ['Up', 2],
    ['Average', 3],
    ['Paeth', 4],
  ])('decodes interlaced images filtered with %s', (_, filter) => {
    // Up to 4 pixels wide or high, some of the passes are empty.
    for (let width = 1; width <= 9; width++) {
      for (let height = 1; height <= 9; height++) {
        const rgb = Uint8Array.from(
          { length: width * height * 3 },
          (_v, i) => (i * 73 + 41) & 255,
        );
        const { rgbChannel } = PNG.load(
          interlacedPng(rgb, width, height, filter),
        );
        expect({ width, height, rgb: rgbChannel }).toEqual({
          width,
          height,
          rgb,
        });
      }
    }
  });
});
