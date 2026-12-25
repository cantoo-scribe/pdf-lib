import { PDFDocument, StandardFonts } from '../../src/api';
import type { EncryptionAlgorithm } from '../../src/core';
import PDFHeader from '../../src/core/document/PDFHeader';
import PDFArray from '../../src/core/objects/PDFArray';
import PDFDict from '../../src/core/objects/PDFDict';
import PDFHexString from '../../src/core/objects/PDFHexString';
import PDFName from '../../src/core/objects/PDFName';
import PDFNull from '../../src/core/objects/PDFNull';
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

    // pdf-lib currently writes strings in the clear, so encrypt them here the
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

  describe('signature /Contents during decryption', () => {
    // Representative DER-encoded PKCS#7 prefix with trailing zero padding,
    // matching how signed PDFs store unencrypted /Contents hex strings.
    const SIGNATURE_DER_HEX =
      '3082083706092A864886F70D010702A082082830820824020101310F300D0609' +
      '00'.repeat(32);

    const buildEncryptedDocWithCustomObjects = async (
      algorithm: EncryptionAlgorithm,
      allowWeakCryptography: boolean | undefined,
      populate: (
        doc: PDFDocument,
        encryptForRef: (ref: PDFRef, text: string) => PDFString,
        encryptHexForRef: (ref: PDFRef, bytes: Uint8Array) => PDFHexString,
      ) => void,
    ) => {
      const pdfDoc = await PDFDocument.create();
      pdfDoc.addPage([200, 200]);
      pdfDoc.encrypt({
        userPassword: USER_PASSWORD,
        ownerPassword: OWNER_PASSWORD,
        algorithm,
        allowWeakCryptography,
      });
      await pdfDoc.flush();

      const security = pdfDoc.context.security!;
      const encryptForRef = (ref: PDFRef, text: string) => {
        const encryptFn = security.getEncryptFn(
          ref.objectNumber,
          ref.generationNumber,
        );
        return PDFString.fromBytes(encryptFn(PDFString.of(text).asBytes()));
      };
      const encryptHexForRef = (ref: PDFRef, rawBytes: Uint8Array) => {
        const encryptFn = security.getEncryptFn(
          ref.objectNumber,
          ref.generationNumber,
        );
        return PDFHexString.fromBytes(encryptFn(rawBytes));
      };

      populate(pdfDoc, encryptForRef, encryptHexForRef);
      return pdfDoc.save({ useObjectStreams: false });
    };

    ALGORITHMS.forEach(([name, algorithm, allowWeakCryptography]) => {
      it(`preserves /Type /Sig /Contents while decrypting sibling strings (${name})`, async () => {
        let sigRef!: PDFRef;
        const certBytes = new Uint8Array([0x30, 0x82, 0x01, 0x0a, 0x02, 0x82]);

        const bytes = await buildEncryptedDocWithCustomObjects(
          algorithm,
          allowWeakCryptography,
          (doc, encryptForRef, encryptHexForRef) => {
            const { context } = doc;
            sigRef = context.nextRef();
            const propBuildFilter = context.obj({
              Name: encryptForRef(sigRef, 'Adobe.PPKLite'),
            });
            const sigDict = context.obj({
              Type: PDFName.of('Sig'),
              Filter: PDFName.of('Adobe.PPKLite'),
              SubFilter: PDFName.of('adbe.pkcs7.detached'),
              ByteRange: [0, 100, 300, 400],
              Contents: PDFHexString.of(SIGNATURE_DER_HEX),
              Name: encryptForRef(sigRef, 'Alice Signer'),
              Reason: encryptForRef(sigRef, 'I approve (final)'),
              Location: encryptForRef(sigRef, 'Paris'),
              ContactInfo: encryptForRef(sigRef, 'alice@example.com'),
              M: encryptForRef(sigRef, "D:20261020201256+00'00'"),
              Cert: encryptHexForRef(sigRef, certBytes),
              Prop_Build: context.obj({ Filter: propBuildFilter }),
            });
            context.assign(sigRef, sigDict);
            doc.catalog.set(PDFName.of('TestSig'), sigRef);
          },
        );

        const raw = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const rawSig = raw.context.lookup(sigRef, PDFDict);
        expect(rawSig.get(PDFName.of('Contents'))?.toString()).toBe(
          `<${SIGNATURE_DER_HEX}>`,
        );
        expect(
          rawSig.lookup(PDFName.of('Reason'), PDFString).decodeText(),
        ).not.toBe('I approve (final)');

        const decrypted = await PDFDocument.load(bytes, {
          password: USER_PASSWORD,
          updateMetadata: false,
        });

        for (const useObjectStreams of [true, false]) {
          const saved = await decrypted.save({ useObjectStreams });
          const reloaded = await PDFDocument.load(saved, {
            updateMetadata: false,
          });
          expect(reloaded.isEncrypted).toBe(false);

          const sig = reloaded.context.lookup(
            reloaded.catalog.get(PDFName.of('TestSig')),
            PDFDict,
          );
          expect(sig.get(PDFName.of('Contents'))?.toString()).toBe(
            `<${SIGNATURE_DER_HEX}>`,
          );
          expect(sig.lookup(PDFName.of('Name'), PDFString).decodeText()).toBe(
            'Alice Signer',
          );
          expect(sig.lookup(PDFName.of('Reason'), PDFString).decodeText()).toBe(
            'I approve (final)',
          );
          expect(
            sig.lookup(PDFName.of('Location'), PDFString).decodeText(),
          ).toBe('Paris');
          expect(
            sig.lookup(PDFName.of('ContactInfo'), PDFString).decodeText(),
          ).toBe('alice@example.com');
          expect(sig.lookup(PDFName.of('M'), PDFString).decodeText()).toBe(
            "D:20261020201256+00'00'",
          );
          expect(
            sig.lookup(PDFName.of('Cert'), PDFHexString).asBytes(),
          ).toEqual(certBytes);
          expect(
            sig
              .lookup(PDFName.of('Prop_Build'), PDFDict)
              .lookup(PDFName.of('Filter'), PDFDict)
              .lookup(PDFName.of('Name'), PDFString)
              .decodeText(),
          ).toBe('Adobe.PPKLite');
        }
      });
    });

    it('preserves /Contents for /Type /DocTimeStamp dictionaries', async () => {
      let dtsRef!: PDFRef;
      const bytes = await buildEncryptedDocWithCustomObjects(
        'AES-256',
        undefined,
        (doc, encryptForRef) => {
          const { context } = doc;
          dtsRef = context.nextRef();
          context.assign(
            dtsRef,
            context.obj({
              Type: PDFName.of('DocTimeStamp'),
              Filter: PDFName.of('Adobe.PPKLite'),
              SubFilter: PDFName.of('ETSI.RFC3161'),
              ByteRange: [0, 120, 420, 500],
              Contents: PDFHexString.of(SIGNATURE_DER_HEX),
              M: encryptForRef(dtsRef, "D:20261020201256+00'00'"),
            }),
          );
          doc.catalog.set(PDFName.of('TestDTS'), dtsRef);
        },
      );

      const decrypted = await PDFDocument.load(bytes, {
        password: USER_PASSWORD,
        updateMetadata: false,
      });
      const dts = decrypted.context.lookup(dtsRef, PDFDict);
      expect(dts.get(PDFName.of('Contents'))?.toString()).toBe(
        `<${SIGNATURE_DER_HEX}>`,
      );
      expect(dts.lookup(PDFName.of('M'), PDFString).decodeText()).toBe(
        "D:20261020201256+00'00'",
      );
    });

    it('preserves /Contents when /Type is omitted and /ByteRange is present (direct or indirect)', async () => {
      let directBrRef!: PDFRef;
      let forwardBrRef!: PDFRef;
      let backwardBrRef!: PDFRef;

      const bytes = await buildEncryptedDocWithCustomObjects(
        'AES-256',
        undefined,
        (doc, encryptForRef) => {
          const { context } = doc;

          const earlierByteRangeRef = context.register(
            context.obj([0, 50, 150, 200]),
          );

          directBrRef = context.nextRef();
          context.assign(
            directBrRef,
            context.obj({
              Filter: PDFName.of('Adobe.PPKLite'),
              ByteRange: [0, 100, 300, 400],
              Contents: PDFHexString.of(SIGNATURE_DER_HEX),
              Reason: encryptForRef(directBrRef, 'Direct ByteRange'),
            }),
          );

          backwardBrRef = context.nextRef();
          context.assign(
            backwardBrRef,
            context.obj({
              Filter: PDFName.of('Adobe.PPKLite'),
              ByteRange: earlierByteRangeRef,
              Contents: PDFHexString.of(SIGNATURE_DER_HEX),
              Reason: encryptForRef(backwardBrRef, 'Backward ref ByteRange'),
            }),
          );

          forwardBrRef = context.nextRef();
          const laterByteRangeRef = context.nextRef();
          context.assign(
            forwardBrRef,
            context.obj({
              Filter: PDFName.of('Adobe.PPKLite'),
              ByteRange: laterByteRangeRef,
              Contents: PDFHexString.of(SIGNATURE_DER_HEX),
              Reason: encryptForRef(forwardBrRef, 'Forward ref ByteRange'),
            }),
          );
          context.assign(laterByteRangeRef, context.obj([0, 60, 160, 260]));

          doc.catalog.set(PDFName.of('DirectBR'), directBrRef);
          doc.catalog.set(PDFName.of('BackwardBR'), backwardBrRef);
          doc.catalog.set(PDFName.of('ForwardBR'), forwardBrRef);
        },
      );

      const decrypted = await PDFDocument.load(bytes, {
        password: USER_PASSWORD,
        updateMetadata: false,
      });

      for (const [ref, expectedReason] of [
        [directBrRef, 'Direct ByteRange'],
        [backwardBrRef, 'Backward ref ByteRange'],
        [forwardBrRef, 'Forward ref ByteRange'],
      ] as const) {
        const sig = decrypted.context.lookup(ref, PDFDict);
        expect(sig.get(PDFName.of('Contents'))?.toString()).toBe(
          `<${SIGNATURE_DER_HEX}>`,
        );
        expect(sig.lookup(PDFName.of('Reason'), PDFString).decodeText()).toBe(
          expectedReason,
        );
      }
    });

    it('preserves /Contents when /Type /Sig has no /ByteRange (hex or literal string)', async () => {
      let hexSigRef!: PDFRef;
      let litSigRef!: PDFRef;

      const bytes = await buildEncryptedDocWithCustomObjects(
        'AES-256',
        undefined,
        (doc, encryptForRef) => {
          const { context } = doc;

          hexSigRef = context.nextRef();
          context.assign(
            hexSigRef,
            context.obj({
              Type: PDFName.of('Sig'),
              Contents: PDFHexString.of(SIGNATURE_DER_HEX),
              Reason: encryptForRef(hexSigRef, 'Hex without ByteRange'),
            }),
          );

          litSigRef = context.nextRef();
          context.assign(
            litSigRef,
            context.obj({
              Type: PDFName.of('Sig'),
              Contents: PDFString.of('RAW_SIG_BYTES'),
              Reason: encryptForRef(litSigRef, 'Literal without ByteRange'),
            }),
          );

          doc.catalog.set(PDFName.of('HexSig'), hexSigRef);
          doc.catalog.set(PDFName.of('LitSig'), litSigRef);
        },
      );

      const decrypted = await PDFDocument.load(bytes, {
        password: USER_PASSWORD,
        updateMetadata: false,
      });

      const hexSig = decrypted.context.lookup(hexSigRef, PDFDict);
      expect(hexSig.get(PDFName.of('Contents'))?.toString()).toBe(
        `<${SIGNATURE_DER_HEX}>`,
      );
      expect(hexSig.lookup(PDFName.of('Reason'), PDFString).decodeText()).toBe(
        'Hex without ByteRange',
      );

      const litSig = decrypted.context.lookup(litSigRef, PDFDict);
      expect(
        litSig.lookup(PDFName.of('Contents'), PDFString).decodeText(),
      ).toBe('RAW_SIG_BYTES');
      expect(litSig.lookup(PDFName.of('Reason'), PDFString).decodeText()).toBe(
        'Literal without ByteRange',
      );
    });

    it('handles an inline signature dict nested in a widget while still decrypting annotation /Contents', async () => {
      let widgetRef!: PDFRef;
      let textAnnotRef!: PDFRef;
      let hexAnnotRef!: PDFRef;
      let nullByteRangeRef!: PDFRef;
      let directNullByteRangeRef!: PDFRef;

      const bytes = await buildEncryptedDocWithCustomObjects(
        'AES-256',
        undefined,
        (doc, encryptForRef, encryptHexForRef) => {
          const { context } = doc;

          widgetRef = context.nextRef();
          const inlineSig = context.obj({
            Type: PDFName.of('Sig'),
            ByteRange: [0, 10, 20, 30],
            Contents: PDFHexString.of(SIGNATURE_DER_HEX),
            Reason: encryptForRef(widgetRef, 'Inline reason'),
          });
          context.assign(
            widgetRef,
            context.obj({
              Type: PDFName.of('Annot'),
              Subtype: PDFName.of('Widget'),
              FT: PDFName.of('Sig'),
              T: encryptForRef(widgetRef, 'Signature1'),
              Contents: encryptForRef(widgetRef, 'Widget tooltip'),
              V: inlineSig,
            }),
          );

          textAnnotRef = context.nextRef();
          context.assign(
            textAnnotRef,
            context.obj({
              Type: PDFName.of('Annot'),
              Subtype: PDFName.of('Text'),
              Contents: encryptForRef(textAnnotRef, 'Sticky note text'),
            }),
          );

          hexAnnotRef = context.nextRef();
          context.assign(
            hexAnnotRef,
            context.obj({
              Type: PDFName.of('Annot'),
              Subtype: PDFName.of('FreeText'),
              Contents: encryptHexForRef(
                hexAnnotRef,
                PDFString.of('Hex note text').asBytes(),
              ),
            }),
          );

          nullByteRangeRef = context.nextRef();
          const nullRef = context.register(PDFNull);
          context.assign(
            nullByteRangeRef,
            context.obj({
              Type: PDFName.of('Annot'),
              Subtype: PDFName.of('Text'),
              ByteRange: nullRef,
              Contents: encryptForRef(nullByteRangeRef, 'Null ByteRange note'),
            }),
          );

          directNullByteRangeRef = context.nextRef();
          context.assign(
            directNullByteRangeRef,
            context.obj({
              ByteRange: PDFNull,
              Contents: encryptForRef(
                directNullByteRangeRef,
                'Direct null ByteRange note',
              ),
            }),
          );

          doc.catalog.set(PDFName.of('TestWidget'), widgetRef);
          doc.catalog.set(PDFName.of('TestTextAnnot'), textAnnotRef);
          doc.catalog.set(PDFName.of('TestHexAnnot'), hexAnnotRef);
          doc.catalog.set(PDFName.of('TestNullBR'), nullByteRangeRef);
          doc.catalog.set(
            PDFName.of('TestDirectNullBR'),
            directNullByteRangeRef,
          );
        },
      );

      const decrypted = await PDFDocument.load(bytes, {
        password: USER_PASSWORD,
        updateMetadata: false,
      });

      const widget = decrypted.context.lookup(widgetRef, PDFDict);
      expect(widget.lookup(PDFName.of('T'), PDFString).decodeText()).toBe(
        'Signature1',
      );
      expect(
        widget.lookup(PDFName.of('Contents'), PDFString).decodeText(),
      ).toBe('Widget tooltip');
      const nestedSig = widget.lookup(PDFName.of('V'), PDFDict);
      expect(nestedSig.get(PDFName.of('Contents'))?.toString()).toBe(
        `<${SIGNATURE_DER_HEX}>`,
      );
      expect(
        nestedSig.lookup(PDFName.of('Reason'), PDFString).decodeText(),
      ).toBe('Inline reason');

      const textAnnot = decrypted.context.lookup(textAnnotRef, PDFDict);
      expect(
        textAnnot.lookup(PDFName.of('Contents'), PDFString).decodeText(),
      ).toBe('Sticky note text');

      const hexAnnot = decrypted.context.lookup(hexAnnotRef, PDFDict);
      expect(
        hexAnnot.lookup(PDFName.of('Contents'), PDFHexString).decodeText(),
      ).toBe('Hex note text');

      const nullBrAnnot = decrypted.context.lookup(nullByteRangeRef, PDFDict);
      expect(
        nullBrAnnot.lookup(PDFName.of('Contents'), PDFString).decodeText(),
      ).toBe('Null ByteRange note');

      const directNullBrDict = decrypted.context.lookup(
        directNullByteRangeRef,
        PDFDict,
      );
      expect(
        directNullBrDict.lookup(PDFName.of('Contents'), PDFString).decodeText(),
      ).toBe('Direct null ByteRange note');
    });

    it('preserves /Contents for a signature appended in an incremental update to an encrypted PDF', async () => {
      const pdfDoc = await PDFDocument.create();
      pdfDoc.addPage([200, 200]);
      pdfDoc.encrypt({
        userPassword: USER_PASSWORD,
        ownerPassword: OWNER_PASSWORD,
        algorithm: 'AES-256',
      });
      const security = pdfDoc.context.security!;
      const baseBytes = await pdfDoc.save({ useObjectStreams: true });

      const baseText = Buffer.from(baseBytes).toString('latin1');
      const startXrefMatch = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(baseText);
      expect(startXrefMatch).not.toBeNull();
      const prevXrefOffset = Number(startXrefMatch![1]);

      const sigObjNum = pdfDoc.context.largestObjectNumber + 5;
      const encryptFn = security.getEncryptFn(sigObjNum, 0);
      const encryptedReason = PDFString.fromBytes(
        encryptFn(PDFString.of('Incremental sign').asBytes()),
      ).toString();

      const prefix = baseText.endsWith('\n') ? baseText : `${baseText}\n`;
      const sigOffset = Buffer.byteLength(prefix, 'latin1');
      const sigObj =
        `${sigObjNum} 0 obj\n` +
        '<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached ' +
        `/ByteRange [0 10 20 30] /Contents <${SIGNATURE_DER_HEX}> /Reason ${encryptedReason} >>\n` +
        'endobj\n';
      const xrefOffset = sigOffset + Buffer.byteLength(sigObj, 'latin1');
      const update =
        `${sigObj}` +
        `xref\n${sigObjNum} 1\n${String(sigOffset).padStart(10, '0')} 00000 n \n` +
        `trailer\n<< /Size ${sigObjNum + 1} /Prev ${prevXrefOffset} >>\n` +
        `startxref\n${xrefOffset}\n%%EOF\n`;

      const signedEncrypted = new Uint8Array(
        Buffer.from(prefix + update, 'latin1'),
      );

      const decrypted = await PDFDocument.load(signedEncrypted, {
        password: USER_PASSWORD,
        updateMetadata: false,
      });
      const sig = decrypted.context.lookup(PDFRef.of(sigObjNum), PDFDict);
      expect(sig.get(PDFName.of('Contents'))?.toString()).toBe(
        `<${SIGNATURE_DER_HEX}>`,
      );
      expect(sig.lookup(PDFName.of('Reason'), PDFString).decodeText()).toBe(
        'Incremental sign',
      );

      const resaved = await PDFDocument.load(await decrypted.save(), {
        updateMetadata: false,
      });
      expect(resaved.isEncrypted).toBe(false);
      const resavedSig = resaved.context.lookup(PDFRef.of(sigObjNum), PDFDict);
      expect(resavedSig.get(PDFName.of('Contents'))?.toString()).toBe(
        `<${SIGNATURE_DER_HEX}>`,
      );
      expect(
        resavedSig.lookup(PDFName.of('Reason'), PDFString).decodeText(),
      ).toBe('Incremental sign');
    });
  });
});
