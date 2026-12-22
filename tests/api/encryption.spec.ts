import { PDFDocument, StandardFonts } from '../../src/api';
import type { EncryptionAlgorithm } from '../../src/core';
import PDFHeader from '../../src/core/document/PDFHeader';
import PDFName from '../../src/core/objects/PDFName';
import PDFDict from '../../src/core/objects/PDFDict';
import PDFNumber from '../../src/core/objects/PDFNumber';
import PDFString from '../../src/core/objects/PDFString';
import PDFRawStream from '../../src/core/objects/PDFRawStream';
import { decodePDFRawStream } from '../../src/core/streams/decode';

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

  ALGORITHMS.forEach(([name, algorithm, allowWeakCryptography]) => {
    it(`compresses the pages but not the catalog using ${name}`, async () => {
      const bytes = await buildEncryptedPdf(algorithm, allowWeakCryptography);

      // Adobe Acrobat can't open an encrypted document if its catalog is in an
      // object stream
      const raw = Buffer.from(bytes).toString('latin1');
      expect(raw).toMatch(/\/Type \/Catalog\b/);
      expect(raw).not.toMatch(/\/Type \/Pages?\b/);

      const reopened = await PDFDocument.load(bytes, {
        password: USER_PASSWORD,
      });
      expect(reopened.getPageCount()).toBe(1);
      expect(reopened.getPage(0).getSize()).toEqual({
        width: 300,
        height: 200,
      });
      expect(decodedContentStreams(reopened)[0]).toContain(SECRET_HEX);
    });
  });

  it('preserves the strings of the page dictionaries', async () => {
    const uri = 'https://example.com/';
    const pdfDoc = await PDFDocument.create();
    const annotation = {
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [20, 20, 120, 40],
      A: { S: 'URI', URI: PDFString.of(uri) },
    };
    pdfDoc
      .addPage([300, 200])
      .node.set(PDFName.of('Annots'), pdfDoc.context.obj([annotation]));
    pdfDoc.encrypt({ userPassword: USER_PASSWORD });

    const reopened = await PDFDocument.load(await pdfDoc.save(), {
      password: USER_PASSWORD,
    });
    const action = reopened
      .getPage(0)
      .node.Annots()!
      .lookup(0, PDFDict)
      .lookup(PDFName.of('A'), PDFDict);
    expect(action.lookup(PDFName.of('URI'), PDFString).asString()).toBe(uri);
  });

  it('keeps all objects readable when it is saved again without the password', async () => {
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    pdfDoc
      .addPage([300, 200])
      .drawText(SECRET, { x: 20, y: 100, size: 14, font });
    pdfDoc.encrypt({ userPassword: USER_PASSWORD });

    // Without object streams, the structure of the document can be read without
    // the password
    const locked = await PDFDocument.load(
      await pdfDoc.save({ useObjectStreams: false }),
      { ignoreEncryption: true },
    );
    const bytes = await locked.save({ useObjectStreams: true });

    const reopened = await PDFDocument.load(bytes, { password: USER_PASSWORD });
    const { Font } = reopened.getPage(0).node.normalizedEntries();
    expect(Font.values()).toHaveLength(1);
    expect(reopened.context.lookup(Font.values()[0])).toBeInstanceOf(PDFDict);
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
    const encrypted = await PDFDocument.load(
      await pdfDoc.save({ useObjectStreams: false }),
      { ignoreEncryption: true },
    );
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
});
