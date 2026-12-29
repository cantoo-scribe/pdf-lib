import { zlibSync } from 'fflate';

import { PDFDocument } from '../../../src/api';
import { DecodedStreamTooLargeError } from '../../../src/core/errors';
import PDFContext from '../../../src/core/PDFContext';
import PDFRawStream from '../../../src/core/objects/PDFRawStream';
import { decodePDFRawStream } from '../../../src/core/streams/decode';
import FlateStream from '../../../src/core/streams/FlateStream';
import Stream from '../../../src/core/streams/Stream';

const zeros = (bytes: number) => zlibSync(new Uint8Array(bytes), { level: 9 });

// Fixed-Huffman zlib stream: one 0, then length-258/distance-1 matches.
const zeroFlateBomb = (decodedLength: number) => {
  const bytes: number[] = [];
  let buf = 0;
  let n = 0;
  const put = (value: number, bits: number) => {
    buf |= value << n;
    n += bits;
    while (n >= 8) {
      bytes.push(buf & 0xff);
      buf >>>= 8;
      n -= 8;
    }
  };
  const putHuffman = (code: number, bits: number) => {
    let rev = 0;
    for (let i = 0; i < bits; i++) {
      rev = (rev << 1) | (code & 1);
      code >>= 1;
    }
    put(rev, bits);
  };

  put(1, 1);
  put(1, 2);
  putHuffman(0b00110000, 8);
  let produced = 1;
  while (produced + 258 <= decodedLength) {
    putHuffman(0b11000101, 8);
    putHuffman(0, 5);
    produced += 258;
  }
  while (produced < decodedLength) {
    putHuffman(0b00110000, 8);
    produced += 1;
  }
  putHuffman(0, 7);
  if (n > 0) bytes.push(buf & 0xff);

  const adler = ((decodedLength % 65521 << 16) | 1) >>> 0;
  const out = new Uint8Array(2 + bytes.length + 4);
  out[0] = 0x78;
  out[1] = 0x9c;
  out.set(bytes, 2);
  out[out.length - 4] = adler >>> 24;
  out[out.length - 3] = (adler >>> 16) & 0xff;
  out[out.length - 2] = (adler >>> 8) & 0xff;
  out[out.length - 1] = adler & 0xff;
  return out;
};

const pdfWithObjectStream = (
  compressed: Uint8Array,
  filter = '/FlateDecode',
) => {
  const enc = new TextEncoder();
  const head = enc.encode(
    `%PDF-1.7\n1 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter ${filter} /Length ${compressed.length} >>\nstream\n`,
  );
  const tail = enc.encode(
    '\nendstream\nendobj\n2 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 2 0 R >>\n%%EOF\n',
  );
  const pdf = new Uint8Array(head.length + compressed.length + tail.length);
  pdf.set(head, 0);
  pdf.set(compressed, head.length);
  pdf.set(tail, head.length + compressed.length);
  return pdf;
};

describe('DecodeStream decoded length limit', () => {
  it('defaults to 256 MiB on new documents', async () => {
    const pdfDoc = await PDFDocument.create();
    expect(pdfDoc.context.maxDecodedStreamLength).toBe(
      PDFContext.defaultMaxDecodedStreamLength,
    );
    expect(PDFContext.defaultMaxDecodedStreamLength).toBe(256 * 1024 * 1024);
  });

  it('decodes streams within the limit', () => {
    const stream = new FlateStream(new Stream(zeros(64 * 1024)));
    expect(stream.decode().length).toBe(64 * 1024);
  });

  it('loads an object stream whose decoded size is within the limit', async () => {
    const compressed = zeros(64 * 1024);
    await expect(
      PDFDocument.load(pdfWithObjectStream(compressed), {
        maxDecodedStreamLength: 128 * 1024,
      }),
    ).resolves.toBeInstanceOf(PDFDocument);
  });

  it('rejects load when maxDecodedStreamLength is exceeded', async () => {
    const compressed = zeros(64 * 1024);
    await expect(
      PDFDocument.load(pdfWithObjectStream(compressed), {
        maxDecodedStreamLength: 32 * 1024,
      }),
    ).rejects.toBeInstanceOf(DecodedStreamTooLargeError);
  });

  it('does not swallow the size error as an invalid object', async () => {
    const compressed = zeros(64 * 1024);
    await expect(
      PDFDocument.load(pdfWithObjectStream(compressed), {
        maxDecodedStreamLength: 32 * 1024,
        throwOnInvalidObject: false,
      }),
    ).rejects.toBeInstanceOf(DecodedStreamTooLargeError);
  });

  it('rejects a #179-style object stream above the default 256 MiB cap', async () => {
    const compressed = zeroFlateBomb(
      PDFContext.defaultMaxDecodedStreamLength + 1024,
    );
    await expect(
      PDFDocument.load(pdfWithObjectStream(compressed)),
    ).rejects.toBeInstanceOf(DecodedStreamTooLargeError);
  }, 30000);

  it('rejects double Flate output above maxDecodedStreamLength', async () => {
    const inner = zeros(64 * 1024);
    const compressed = zlibSync(inner, { level: 9 });

    await expect(
      PDFDocument.load(
        pdfWithObjectStream(compressed, '[/FlateDecode /FlateDecode]'),
        { maxDecodedStreamLength: 32 * 1024 },
      ),
    ).rejects.toBeInstanceOf(DecodedStreamTooLargeError);
  });

  it('keeps the load limit for later stream decoding', async () => {
    const context = PDFContext.create();
    context.maxDecodedStreamLength = 32 * 1024;
    const compressed = zeros(64 * 1024);
    const stream = PDFRawStream.of(
      context.obj({ Filter: 'FlateDecode' }),
      compressed,
    );

    expect(() => decodePDFRawStream(stream).decode()).toThrow(
      DecodedStreamTooLargeError,
    );
  });

  it('can raise the limit on an open document before later decoding', async () => {
    const pdfDoc = await PDFDocument.create();
    await pdfDoc.attach(new Uint8Array(64 * 1024), 'zeros.bin');
    const bytes = await pdfDoc.save();

    const loaded = await PDFDocument.load(bytes, {
      maxDecodedStreamLength: 32 * 1024,
    });
    expect(() => loaded.getAttachments()).toThrow(DecodedStreamTooLargeError);

    loaded.setMaxDecodedStreamLength(128 * 1024);
    expect(loaded.getAttachments()[0].data.length).toBe(64 * 1024);
  });
});
