import { deflateSync } from 'zlib';

import { PDFDocument } from '../../../src/api';
import { DecodedStreamTooLargeError } from '../../../src/core/errors';
import DecodeStream, {
  DEFAULT_MAX_DECODED_LENGTH,
} from '../../../src/core/streams/DecodeStream';
import FlateStream from '../../../src/core/streams/FlateStream';
import Stream from '../../../src/core/streams/Stream';

const zeros = (bytes: number) =>
  new Uint8Array(deflateSync(new Uint8Array(bytes), { level: 9 }));

describe('DecodeStream maximum decoded length', () => {
  afterEach(() => {
    DecodeStream.maxDecodedLength = DEFAULT_MAX_DECODED_LENGTH;
  });

  it('defaults to 100 MiB', () => {
    expect(DecodeStream.maxDecodedLength).toBe(100 * 1024 * 1024);
  });

  it('decodes streams up to the limit', () => {
    DecodeStream.maxDecodedLength = 64 * 1024;
    const stream = new FlateStream(new Stream(zeros(64 * 1024)));
    expect(stream.decode().length).toBe(64 * 1024);
  });

  it('throws DecodedStreamTooLargeError past the limit', () => {
    DecodeStream.maxDecodedLength = 64 * 1024;
    const stream = new FlateStream(new Stream(zeros(64 * 1024 + 1)));
    expect(() => stream.decode()).toThrow(DecodedStreamTooLargeError);
  });

  it('stops a decompression bomb in an object stream on load (#179)', async () => {
    DecodeStream.maxDecodedLength = 1024 * 1024;
    const compressed = zeros(16 * 1024 * 1024);
    const enc = new TextEncoder();
    const head = enc.encode(
      `%PDF-1.7\n1 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
    );
    const tail = enc.encode(
      '\nendstream\nendobj\n2 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 2 0 R >>\n%%EOF\n',
    );
    const pdf = new Uint8Array(head.length + compressed.length + tail.length);
    pdf.set(head, 0);
    pdf.set(compressed, head.length);
    pdf.set(tail, head.length + compressed.length);
    const ensureBuffer = jest.spyOn(
      DecodeStream.prototype as unknown as {
        ensureBuffer: (requested: number) => Uint8Array;
      },
      'ensureBuffer',
    );
    // The parser reports the refused object stream as an invalid object:
    // skipped by default, an error with `throwOnInvalidObject`. Either way the
    // 16 MiB are never allocated.
    await expect(
      PDFDocument.load(pdf, { throwOnInvalidObject: true }),
    ).rejects.toThrow(/invalid object/);
    await expect(PDFDocument.load(pdf)).resolves.toBeInstanceOf(PDFDocument);
    const refused = ensureBuffer.mock.results.filter(
      (r) =>
        r.type === 'throw' && r.value instanceof DecodedStreamTooLargeError,
    );
    expect(refused).toHaveLength(2);
    expect(
      Math.max(
        ...ensureBuffer.mock.results
          .filter((r) => r.type === 'return')
          .map((r) => (r.value as Uint8Array).byteLength),
      ),
    ).toBeLessThanOrEqual(1024 * 1024);
    ensureBuffer.mockRestore();
  });
});

describe('public API', () => {
  it('exports DecodeStream, the default limit and the error from the package root', async () => {
    const api = await import('../../../src');
    expect(api.DecodeStream).toBe(DecodeStream);
    expect(api.DEFAULT_MAX_DECODED_LENGTH).toBe(DEFAULT_MAX_DECODED_LENGTH);
    expect(api.DecodedStreamTooLargeError).toBe(DecodedStreamTooLargeError);
  });
});
