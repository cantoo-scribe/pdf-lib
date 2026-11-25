import { PDFDocument, StandardFonts } from '../../src/api';
import type { EncryptionAlgorithm } from '../../src/core';
import PDFHeader from '../../src/core/document/PDFHeader';
import PDFArray from '../../src/core/objects/PDFArray';
import PDFDict from '../../src/core/objects/PDFDict';
import PDFHexString from '../../src/core/objects/PDFHexString';
import PDFName from '../../src/core/objects/PDFName';
import PDFNumber from '../../src/core/objects/PDFNumber';
import PDFObject from '../../src/core/objects/PDFObject';
import PDFRawStream from '../../src/core/objects/PDFRawStream';
import PDFRef from '../../src/core/objects/PDFRef';
import PDFString from '../../src/core/objects/PDFString';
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

  const firstIdHex = (doc: PDFDocument) => {
    const ids = doc.context.lookup(doc.context.trailerInfo.ID, PDFArray);
    const first = ids.lookup(0);
    if (first instanceof PDFHexString || first instanceof PDFString) {
      return Buffer.from(first.asBytes()).toString('hex');
    }
    throw new Error('Unexpected /ID entry');
  };

  const encryptStringsAsLiterals = (
    object: PDFObject,
    encryptFn: (bytes: Uint8Array) => Uint8Array,
  ): PDFObject => {
    if (object instanceof PDFString || object instanceof PDFHexString) {
      return PDFString.fromBytes(encryptFn(object.asBytes()));
    }
    if (object instanceof PDFArray) {
      for (let idx = 0, len = object.size(); idx < len; idx++) {
        object.set(idx, encryptStringsAsLiterals(object.get(idx), encryptFn));
      }
      return object;
    }
    if (object instanceof PDFRawStream) {
      encryptStringsAsLiterals(object.dict, encryptFn);
      return object;
    }
    if (object instanceof PDFDict) {
      object.entries().forEach(([key, value]) => {
        object.set(key, encryptStringsAsLiterals(value, encryptFn));
      });
      return object;
    }
    return object;
  };

  it('keeps decrypted literal strings that contain parentheses or backslashes', async () => {
    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage();
    pdfDoc.setSubject('a)b\\c(d');
    pdfDoc.catalog.set(
      PDFName.of('WinPath'),
      PDFString.of('C:\\\\temp \\(draft\\)'),
    );
    pdfDoc.encrypt({
      userPassword: USER_PASSWORD,
      ownerPassword: OWNER_PASSWORD,
    });
    await pdfDoc.flush();

    // pdf-lib writes encrypted strings as hex strings, so encrypt them here the
    // way a producer such as qpdf or Acrobat would: as literal strings.
    const security = pdfDoc.context.security!;
    const encryptRef = pdfDoc.context.trailerInfo.Encrypt;
    pdfDoc.context.enumerateIndirectObjects().forEach(([ref, object]) => {
      if (encryptRef instanceof PDFRef && ref === encryptRef) return;
      const encryptFn = security.getEncryptFn(
        ref.objectNumber,
        ref.generationNumber,
      );
      pdfDoc.context.assign(ref, encryptStringsAsLiterals(object, encryptFn));
    });
    // Already encrypted above: the writer must not do it a second time.
    pdfDoc.context.security = undefined;

    const protectedBytes = await pdfDoc.save({ useObjectStreams: false });
    const locked = await PDFDocument.load(protectedBytes, {
      ignoreEncryption: true,
    });
    expect(locked.getSubject()).not.toBe('a)b\\c(d');

    const unlocked = await PDFDocument.load(protectedBytes, {
      password: USER_PASSWORD,
      updateMetadata: false,
    });
    expect(unlocked.getSubject()).toBe('a)b\\c(d');
    expect(
      unlocked.catalog.lookup(PDFName.of('WinPath'), PDFString).decodeText(),
    ).toBe('C:\\temp (draft)');

    const reopened = await PDFDocument.load(await unlocked.save());
    expect(reopened.isEncrypted).toBe(false);
    expect(reopened.getSubject()).toBe('a)b\\c(d');
    expect(
      reopened.catalog.lookup(PDFName.of('WinPath'), PDFString).decodeText(),
    ).toBe('C:\\temp (draft)');
  });

  it('decrypts when an unreferenced classic trailer carries another /ID before startxref', async () => {
    const bytes = await buildEncryptedPdf('AES-256');
    const text = Buffer.from(bytes).toString('latin1');
    const startxrefIndex = text.lastIndexOf('startxref');
    expect(startxrefIndex).toBeGreaterThan(0);
    const withBogusTrailer = new Uint8Array(
      Buffer.from(
        `${text.slice(0, startxrefIndex)}trailer\n<< /Size 1 /ID [ <${'00'.repeat(16)}> <${'11'.repeat(16)}> ] >>\n${text.slice(startxrefIndex)}`,
        'latin1',
      ),
    );

    await expect(
      PDFDocument.load(withBogusTrailer, { password: 'wrong-password' }),
    ).rejects.toThrow('Password incorrect');

    const reopened = await PDFDocument.load(withBogusTrailer, {
      password: USER_PASSWORD,
    });
    expect(decodedContentStreams(reopened)[0]).toContain(SECRET_HEX);
  });

  it('decrypts by following startxref -> /Prev instead of a trailing xref stream /ID', async () => {
    const bytes = await buildEncryptedPdf('RC4-128', true);
    const text = Buffer.from(bytes).toString('latin1');
    const startxrefMatch = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(text);
    expect(startxrefMatch).not.toBeNull();
    const firstXrefOffset = Number(startxrefMatch![1]);
    const head = text.slice(0, firstXrefOffset);
    const firstXrefObj = text.slice(firstXrefOffset, startxrefMatch!.index);
    const idPattern = /\/ID\s*\[\s*<[^>]+>\s*<[^>]+>\s*\]/;
    const encryptPattern = /\/Encrypt\s+\d+\s+\d+\s+R/;
    expect(firstXrefObj).toMatch(idPattern);
    expect(firstXrefObj).toMatch(encryptPattern);

    const prevXrefObj = firstXrefObj
      .replace(/^\d+ 0 obj/, '999 0 obj')
      .replace(idPattern, `/ID [ <${'aa'.repeat(16)}> <${'bb'.repeat(16)}> ]`);
    const placeholder = '/Prev 0000000000';
    const firstWithPrev = firstXrefObj
      .replace(encryptPattern, '')
      .replace('/Type /XRef', `/Type /XRef ${placeholder}`);
    const prefix = `${head}${firstWithPrev}startxref\n0\n%%EOF\n`;
    const prevOffset = Buffer.byteLength(prefix, 'latin1');
    const patchedPrefix = prefix.replace(
      placeholder,
      `/Prev ${String(prevOffset).padStart(10, '0')}`,
    );
    const linearizedLike = new Uint8Array(
      Buffer.from(
        `${patchedPrefix}${prevXrefObj}startxref\n${firstXrefOffset}\n%%EOF\n`,
        'latin1',
      ),
    );

    const reopened = await PDFDocument.load(linearizedLike, {
      password: USER_PASSWORD,
    });
    expect(decodedContentStreams(reopened)[0]).toContain(SECRET_HEX);
  });

  it.each([
    ['RC4-128', true],
    ['AES-256', false],
  ] as const)(
    'preserves permanent /ID bytes after decrypting %s',
    async (algorithm, allowWeakCryptography) => {
      const bytes = await buildEncryptedPdf(algorithm, allowWeakCryptography);
      const rawDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const originalId = firstIdHex(rawDoc);
      const decrypted = await PDFDocument.load(bytes, {
        password: USER_PASSWORD,
        updateMetadata: false,
      });
      expect(firstIdHex(decrypted)).toBe(originalId);

      const resaved = await PDFDocument.load(await decrypted.save());
      expect(resaved.isEncrypted).toBe(false);
      expect(firstIdHex(resaved)).toBe(originalId);
    },
  );

  it.each([
    ['a cyclic /Prev', (xrefOffset: number) => `/Prev ${xrefOffset}`],
    ['a malformed non-numeric /Prev', () => '/Prev (bad)'],
    ['a null /Prev', () => '/Prev null'],
    ['an unresolved /XRefStm', () => '/XRefStm 999999'],
    ['a null /XRefStm', () => '/XRefStm null'],
  ])(
    'recovers encryption metadata without throwing on %s',
    async (_label, badLink) => {
      const locked = await buildEncryptedPdf('RC4-128', true);
      const raw = Buffer.from(locked).toString('latin1');
      const base = raw.endsWith('\n') ? raw : `${raw}\n`;
      const xrefOffset = Buffer.byteLength(base, 'latin1');
      const sparseUpdate = `xref\n0 0\ntrailer\n<< /Size 999 ${badLink(xrefOffset)} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
      const bytes = new Uint8Array(Buffer.from(base + sparseUpdate, 'latin1'));

      await expect(
        PDFDocument.load(bytes, { password: 'wrong-password' }),
      ).rejects.toThrow('Password incorrect');
      const reopened = await PDFDocument.load(bytes, {
        password: USER_PASSWORD,
      });
      expect(decodedContentStreams(reopened)[0]).toContain(SECRET_HEX);
    },
  );

  describe('objects written outside object streams', () => {
    const LANG = PDFName.of('Lang');

    [true, false].forEach((useObjectStreams) => {
      it(`encrypts their strings (useObjectStreams: ${useObjectStreams})`, async () => {
        const pdfDoc = await PDFDocument.create();
        pdfDoc.addPage();
        pdfDoc.catalog.set(LANG, PDFString.of('en-GB'));
        pdfDoc.encrypt({
          userPassword: USER_PASSWORD,
          ownerPassword: OWNER_PASSWORD,
        });
        const bytes = await pdfDoc.save({ useObjectStreams });

        expect(Buffer.from(bytes).toString('latin1')).not.toContain('(en-GB)');
        const reopened = await PDFDocument.load(bytes, {
          password: USER_PASSWORD,
        });
        expect(
          reopened.catalog.lookup(LANG, PDFString, PDFHexString).decodeText(),
        ).toBe('en-GB');
      });
    });

    it('encrypts strings nested in arrays and stream dictionaries', async () => {
      const pdfDoc = await PDFDocument.create();
      pdfDoc.addPage();
      const { context } = pdfDoc;
      const nested = context.obj({ Items: [PDFString.of('inside array')] });
      pdfDoc.catalog.set(PDFName.of('Nested'), context.register(nested));
      const stream = context.stream('contents', {
        Desc: PDFString.of('inside stream dict'),
      });
      pdfDoc.catalog.set(PDFName.of('Stream'), context.register(stream));
      pdfDoc.encrypt({ userPassword: USER_PASSWORD });
      const bytes = await pdfDoc.save({ useObjectStreams: false });

      const text = Buffer.from(bytes).toString('latin1');
      expect(text).not.toContain('inside array');
      expect(text).not.toContain('inside stream dict');
      const reopened = await PDFDocument.load(bytes, {
        password: USER_PASSWORD,
      });
      expect(
        reopened.catalog
          .lookup(PDFName.of('Nested'), PDFDict)
          .lookup(PDFName.of('Items'), PDFArray)
          .lookup(0, PDFString, PDFHexString)
          .decodeText(),
      ).toBe('inside array');
      expect(
        (reopened.catalog.lookup(PDFName.of('Stream')) as PDFRawStream).dict
          .lookup(PDFName.of('Desc'), PDFString, PDFHexString)
          .decodeText(),
      ).toBe('inside stream dict');
    });

    const signatures: [string, Record<string, unknown>][] = [
      ['/Type /Sig', { Type: 'Sig' }],
      ['/Type /DocTimeStamp', { Type: 'DocTimeStamp' }],
      ['no /Type and a /ByteRange', { ByteRange: [0, 0, 0, 0] }],
    ];
    signatures.forEach(([name, entries]) => {
      it(`leaves a signature's /Contents as it is (${name})`, async () => {
        const pdfDoc = await PDFDocument.create();
        pdfDoc.addPage();
        const signature = pdfDoc.context.obj({
          ...(entries as Record<string, string>),
          Contents: PDFHexString.of('AABBCCDD'),
          Reason: PDFString.of('a reason'),
        });
        pdfDoc.catalog.set(
          PDFName.of('Signature'),
          pdfDoc.context.register(signature),
        );
        pdfDoc.encrypt({ userPassword: USER_PASSWORD });
        const bytes = await pdfDoc.save({ useObjectStreams: false });

        const text = Buffer.from(bytes).toString('latin1');
        expect(text).toContain('/Contents <AABBCCDD>');
        expect(text).not.toContain('a reason');
      });
    });
  });

  describe('saving leaves the document as it was', () => {
    const open = (bytes: Uint8Array) =>
      PDFDocument.load(bytes, { password: USER_PASSWORD });
    const LANG = PDFName.of('Lang');

    [true, false].forEach((useObjectStreams) => {
      it(`writes the same text when saved twice (useObjectStreams: ${useObjectStreams})`, async () => {
        const pdfDoc = await PDFDocument.create();
        const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
        pdfDoc.addPage([300, 200]).drawText(SECRET, { font, size: 12 });
        pdfDoc.catalog.set(LANG, PDFString.of('en-GB'));
        pdfDoc.encrypt({ userPassword: USER_PASSWORD });

        await pdfDoc.save({ useObjectStreams });
        const reopened = await open(await pdfDoc.save({ useObjectStreams }));

        expect(
          reopened.catalog.lookup(LANG, PDFString, PDFHexString).decodeText(),
        ).toBe('en-GB');
        expect(decodedContentStreams(reopened)[0]).toContain(SECRET_HEX);
      });
    });

    it('encrypts an array used by two objects with the key of each', async () => {
      const pdfDoc = await PDFDocument.create();
      pdfDoc.addPage();
      const { context } = pdfDoc;
      const shared = context.obj([PDFString.of('shared text')]);
      const keys = ['First', 'Second'].map((name) => PDFName.of(name));
      keys.forEach((key) =>
        pdfDoc.catalog.set(key, context.register(context.obj({ shared }))),
      );
      pdfDoc.encrypt({ userPassword: USER_PASSWORD });
      const reopened = await open(
        await pdfDoc.save({ useObjectStreams: false }),
      );

      keys.forEach((key) => {
        const array = reopened.catalog
          .lookup(key, PDFDict)
          .lookup(PDFName.of('shared'), PDFArray);
        expect(array.lookup(0, PDFString, PDFHexString).decodeText()).toBe(
          'shared text',
        );
      });
    });

    it('encrypts a string that is an object of its own', async () => {
      const pdfDoc = await PDFDocument.create();
      pdfDoc.addPage();
      const ref = pdfDoc.context.register(PDFString.of('on its own'));
      pdfDoc.catalog.set(LANG, ref);
      pdfDoc.encrypt({ userPassword: USER_PASSWORD });
      const bytes = await pdfDoc.save({ useObjectStreams: false });

      expect(Buffer.from(bytes).toString('latin1')).not.toContain('on its own');
      const reopened = await open(bytes);
      expect(
        reopened.catalog.lookup(LANG, PDFString, PDFHexString).decodeText(),
      ).toBe('on its own');
    });
  });
});
