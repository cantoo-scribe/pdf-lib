import { PDFDocument, StandardFonts } from '../../src/api';
import type { EncryptionAlgorithm } from '../../src/core';
import PDFHeader from '../../src/core/document/PDFHeader';
import PDFName from '../../src/core/objects/PDFName';
import PDFArray from '../../src/core/objects/PDFArray';
import PDFDict from '../../src/core/objects/PDFDict';
import PDFNumber from '../../src/core/objects/PDFNumber';
import PDFRawStream from '../../src/core/objects/PDFRawStream';
import PDFRef from '../../src/core/objects/PDFRef';
import PDFStream from '../../src/core/objects/PDFStream';
import { decodePDFRawStream } from '../../src/core/streams/decode';
import { mergeIntoTypedArray } from '../../src/utils';
import * as rng from '../../src/utils/rng';

const SECRET = 'Top secret payload';
const USER_PASSWORD = 'sekret';
const OWNER_PASSWORD = 'owner';

// 'Top secret payload' as it appears in a content stream's hex string operand
const SECRET_HEX = SECRET.split('')
  .map((char) => char.charCodeAt(0).toString(16).padStart(2, '0'))
  .join('')
  .toUpperCase();

const ALGORITHMS: Array<[string, EncryptionAlgorithm, boolean?]> = [
  ['RC4 40-bit (V1/R2)', 'RC4-40', true],
  ['RC4 128-bit (V2/R3)', 'RC4-128', true],
  ['AES-128 (V4/R4)', 'AES-128'],
  ['AES-256 (V5/R6)', 'AES-256'],
];

const buildEncryptedPdf = async (
  algorithm: EncryptionAlgorithm,
  allowWeakCryptography?: boolean,
) => {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  pdfDoc
    .addPage([300, 200])
    .drawText(SECRET, { x: 20, y: 100, size: 14, font });

  pdfDoc.encrypt({
    userPassword: USER_PASSWORD,
    ownerPassword: OWNER_PASSWORD,
    permissions: { printing: 'highResolution' },
    algorithm,
    allowWeakCryptography,
  });

  return pdfDoc.save();
};

const decodedContentStreams = (pdfDoc: PDFDocument) => {
  const streams: string[] = [];
  pdfDoc.context.enumerateIndirectObjects().forEach(([, object]) => {
    if (!(object instanceof PDFRawStream)) return;
    try {
      const decoded = decodePDFRawStream(object).decode();
      const text = String.fromCharCode(...Array.from(decoded));
      if (text.includes('BT')) streams.push(text);
    } catch {
      // Not every raw stream is a flate encoded content stream
    }
  });
  return streams;
};

describe('PDFDocument.encrypt', () => {
  ALGORITHMS.forEach(([name, algorithm, allowWeakCryptography]) => {
    describe(`using ${name}`, () => {
      it('writes an encryption dictionary and no plaintext', async () => {
        const bytes = await buildEncryptedPdf(algorithm, allowWeakCryptography);
        const raw = String.fromCharCode(...Array.from(bytes));

        expect(raw).toContain('/Encrypt');
        expect(raw).not.toContain(SECRET);
      });

      it('round trips through the decrypter with the user password', async () => {
        const bytes = await buildEncryptedPdf(algorithm, allowWeakCryptography);
        const reopened = await PDFDocument.load(bytes, {
          password: USER_PASSWORD,
        });

        const streams = decodedContentStreams(reopened);
        expect(streams.length).toBe(1);
        expect(streams[0]).toContain(SECRET_HEX);
      });

      it('round trips through the decrypter with the owner password', async () => {
        const bytes = await buildEncryptedPdf(algorithm, allowWeakCryptography);
        const reopened = await PDFDocument.load(bytes, {
          password: OWNER_PASSWORD,
        });

        expect(decodedContentStreams(reopened)[0]).toContain(SECRET_HEX);
      });

      it('rejects an incorrect password', async () => {
        const bytes = await buildEncryptedPdf(algorithm, allowWeakCryptography);
        await expect(
          PDFDocument.load(bytes, { password: 'wrong-password' }),
        ).rejects.toThrow();
      });
    });
  });

  it('defaults to AES-256 and raises an older header', async () => {
    const pdfDoc = await PDFDocument.create();
    pdfDoc.context.header = PDFHeader.forVersion(1, 3);
    pdfDoc.addPage();
    pdfDoc.encrypt({ userPassword: USER_PASSWORD });

    expect(pdfDoc.context.header.getVersionString()).toBe('1.7');
    const encryptDict = pdfDoc.context.lookup(
      pdfDoc.context.trailerInfo.Encrypt,
      PDFDict,
    );
    expect(encryptDict.lookup(PDFName.of('V'), PDFNumber).asNumber()).toBe(5);
    expect(encryptDict.lookup(PDFName.of('R'), PDFNumber).asNumber()).toBe(6);
    expect(
      pdfDoc.catalog
        .lookup(PDFName.of('Extensions'), PDFDict)
        .lookup(PDFName.of('ADBE'), PDFDict)
        .lookup(PDFName.of('ExtensionLevel'), PDFNumber)
        .asNumber(),
    ).toBe(8);
  });

  it('refuses RC4 unless allowWeakCryptography is set', async () => {
    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage();
    expect(() =>
      pdfDoc.encrypt({ userPassword: USER_PASSWORD, algorithm: 'RC4-128' }),
    ).toThrow(/allowWeakCryptography/);
  });

  it('round trips a Unicode password with AES-256', async () => {
    const password = 'clé 🔒';
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    pdfDoc
      .addPage([300, 200])
      .drawText(SECRET, { x: 20, y: 100, size: 14, font });
    pdfDoc.encrypt({ userPassword: password });

    const reopened = await PDFDocument.load(await pdfDoc.save(), { password });
    expect(decodedContentStreams(reopened)[0]).toContain(SECRET_HEX);
  });

  it('decrypts when the crypt filters are indirect objects', async () => {
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    pdfDoc
      .addPage([300, 200])
      .drawText(SECRET, { x: 20, y: 100, size: 14, font });
    pdfDoc.encrypt({ userPassword: '', ownerPassword: OWNER_PASSWORD });

    // Some producers (e.g. iText 2.x) write /CF and each crypt filter as
    // indirect objects instead of inline dictionaries.
    const encrypted = await PDFDocument.load(await pdfDoc.save(), {
      ignoreEncryption: true,
    });
    const { context } = encrypted;
    const encryptDict = context.lookup(context.trailerInfo.Encrypt, PDFDict);
    const cf = encryptDict.lookup(PDFName.of('CF'), PDFDict);
    const stdCf = cf.lookup(PDFName.of('StdCF'), PDFDict);
    cf.set(PDFName.of('StdCF'), context.register(stdCf));
    encryptDict.set(PDFName.of('CF'), context.register(cf));
    const bytes = await encrypted.save({ useObjectStreams: false });

    const reopened = await PDFDocument.load(bytes, { password: '' });
    expect(decodedContentStreams(reopened)[0]).toContain(SECRET_HEX);
  });

  it('decrypts AES-CBC streams with forward indirect /Length whose ciphertext ends in 0x0D', async () => {
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    pdfDoc
      .addPage([300, 200])
      .drawText(`${SECRET} - page 1`, { x: 20, y: 100, size: 14, font });

    // Seed getRandomBytes deterministically so encryption keys and IVs are repeatable.
    let counter = 1;
    const randomSpy = jest
      .spyOn(rng, 'getRandomBytes')
      .mockImplementation((byteCount: number) => {
        const out = new Uint8Array(byteCount);
        const seed = counter++;
        for (let i = 0; i < byteCount; i++) {
          out[i] = ((seed >>> ((i % 4) * 8)) + i * 31) & 0xff;
        }
        return out;
      });

    let baseBytes: Uint8Array;
    let contentRef: PDFRef;
    let expectedDecryptedContents: Uint8Array;
    let targetCiphertext: Uint8Array | undefined;

    try {
      pdfDoc.encrypt({
        userPassword: '',
        ownerPassword: OWNER_PASSWORD,
        algorithm: 'AES-128',
      });
      baseBytes = await pdfDoc.save({ useObjectStreams: false });

      // Load with password to recover the compressed plaintext content stream
      // and re-encrypt it with deterministic IVs until the last ciphertext byte is 0x0D.
      const decrypted = await PDFDocument.load(baseBytes, { password: '' });
      const rawContents = decrypted.getPage(0).node.get(PDFName.of('Contents'));
      contentRef =
        rawContents instanceof PDFArray
          ? (rawContents.get(0) as PDFRef)
          : (rawContents as PDFRef);
      const decryptedStream = decrypted.context.lookup(
        contentRef,
        PDFStream,
      ) as PDFRawStream;
      expectedDecryptedContents = decryptedStream.contents;
      // Ensure the final AES-CBC block contains actual payload bytes, not pure padding.
      expect(expectedDecryptedContents.length % 16).not.toBe(0);
      const encryptFn = pdfDoc.context.security!.getEncryptFn(
        contentRef.objectNumber,
        contentRef.generationNumber,
      );

      for (let attempt = 0; attempt < 4096; attempt++) {
        const candidate = encryptFn(expectedDecryptedContents);
        if (candidate[candidate.length - 1] === 0x0d) {
          targetCiphertext = candidate;
          break;
        }
      }
    } finally {
      randomSpy.mockRestore();
    }

    expect(targetCiphertext).toBeDefined();
    const ciphertext = targetCiphertext!;

    // Rewrite the content stream object to use a forward indirect /Length object
    // appearing after the stream, testing both LF and CRLF after `stream`.
    const baseStr = String.fromCharCode(...Array.from(baseBytes));
    const objHeader = `${contentRef.objectNumber} ${contentRef.generationNumber} obj`;
    const objStart = baseStr.indexOf(objHeader);
    expect(objStart).toBeGreaterThan(-1);
    const objEnd = baseStr.indexOf('endobj', objStart) + 'endobj'.length;
    const lenObjNum = 999;

    for (const streamEol of ['\n', '\r\n']) {
      const modifiedPdf = mergeIntoTypedArray(
        baseBytes.subarray(0, objStart),
        `${objHeader}\n<< /Filter /FlateDecode /Length ${lenObjNum} 0 R >>\nstream${streamEol}`,
        ciphertext,
        `\nendstream\nendobj\n${lenObjNum} 0 obj\n${ciphertext.length}\nendobj`,
        baseBytes.subarray(objEnd),
      );

      const reopened = await PDFDocument.load(modifiedPdf, { password: '' });
      const reopenedStream = reopened.context.lookup(
        contentRef,
        PDFStream,
      ) as PDFRawStream;
      expect(reopenedStream.contents).toEqual(expectedDecryptedContents);

      const copied = await PDFDocument.create();
      const [page] = await copied.copyPages(reopened, [0]);
      copied.addPage(page);
      const saved = await PDFDocument.load(await copied.save());

      const streams = decodedContentStreams(saved);
      expect(streams.length).toBe(1);
      expect(streams[0]).toContain(SECRET_HEX);
      expect(streams[0]).toContain('ET');
    }
  });
});
