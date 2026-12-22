import fs from 'fs';

import {
  PDFCatalog,
  PDFContext,
  PDFName,
  PDFObjectParser,
  PDFPageLeaf,
  PDFPageTree,
  PDFRawStream,
  PDFRef,
  PDFSecurity,
  PDFStreamWriter,
  PDFXRefStreamParser,
} from '../../../src/index';

const expectedPdfBytes = new Uint8Array(
  fs.readFileSync('./tests/core/writers/data/stream-writer-1.pdf'),
);

const contentStreamText = `
  BT
    /F1 24 Tf
    100 100 Td
    (Hello World and stuff!) Tj
  ET
`;

describe('PDFStreamWriter', () => {
  it('serializes PDFContext objects using Indirect Objects, Object Streams, and XRef Streams', async () => {
    const context = PDFContext.create();

    const contentStream = context.flateStream(contentStreamText);
    const contentStreamRef = PDFRef.of(9000);
    context.assign(contentStreamRef, contentStream);

    const fontDict = context.obj({
      Type: 'Font',
      Subtype: 'Type1',
      Name: 'F1',
      BaseFont: 'Helvetica',
      Encoding: 'MacRomanEncoding',
    });
    const fontDictRef = context.register(fontDict);

    const page = context.obj({
      Type: 'Page',
      MediaBox: [0, 0, 612, 792],
      Contents: contentStreamRef,
      Resources: { Font: { F1: fontDictRef } },
    });
    const pageRef = context.register(page);

    const pages = context.obj({
      Type: 'Pages',
      Kids: [pageRef],
      Count: 1,
    });
    const pagesRef = context.register(pages);
    page.set(PDFName.of('Parent'), pagesRef);

    const catalog = context.obj({
      Type: 'Catalog',
      Pages: pagesRef,
    });
    context.trailerInfo.Root = context.register(catalog);

    const buffer = await PDFStreamWriter.forContext(
      context,
      Infinity,
      false,
      2,
    ).serializeToBuffer();

    expect(buffer.length).toBe(expectedPdfBytes.length);
    expect(buffer).toEqual(expectedPdfBytes);
  });

  describe('choice of the objects to put in object streams', () => {
    const buildDocument = () => {
      const context = PDFContext.create();

      const pageTree = PDFPageTree.withContext(context);
      const pageTreeRef = context.register(pageTree);
      const pageRef = context.register(
        PDFPageLeaf.withContextAndParent(context, pageTreeRef),
      );
      pageTree.pushLeafNode(pageRef);

      const catalog = PDFCatalog.withContextAndPages(context, pageTreeRef);
      const catalogRef = context.register(catalog);
      context.trailerInfo.Root = catalogRef;

      const dictRef = context.register(context.obj({ Foo: 'Bar' }));

      return { context, catalogRef, pageTreeRef, pageRef, dictRef };
    };

    const encrypt = (context: PDFContext) => {
      const options = { userPassword: 'user', ownerPassword: 'owner' };
      context.security = PDFSecurity.create(context, options).encrypt();
      return context.trailerInfo.Encrypt as PDFRef;
    };

    // Saves the document, and looks in its XRef Stream where a reader finds each
    // object
    const saveAndLocateObjects = async (context: PDFContext) => {
      const writer = PDFStreamWriter.forContext(context, Infinity);
      const bytes = await writer.serializeToBuffer();

      const pdf = Buffer.from(bytes).toString('latin1');
      const xrefOffset = Number(pdf.match(/startxref\n(\d+)\n/)![1]);
      const xrefStream = PDFObjectParser.forBytes(
        bytes.subarray(pdf.indexOf('<<', xrefOffset)),
        PDFContext.create(),
      ).parseObject() as PDFRawStream;
      const entries =
        PDFXRefStreamParser.forStream(xrefStream).parseIntoContext();

      const isInObjectStream = (ref: PDFRef) =>
        entries.find((entry) => entry.ref === ref)!.inObjectStream;

      return { entries, isInObjectStream };
    };

    it('includes the catalog, the page tree and the pages', async () => {
      const { context, catalogRef, pageTreeRef, pageRef, dictRef } =
        buildDocument();

      const { isInObjectStream } = await saveAndLocateObjects(context);

      expect(isInObjectStream(catalogRef)).toBe(true);
      expect(isInObjectStream(pageTreeRef)).toBe(true);
      expect(isInObjectStream(pageRef)).toBe(true);
      expect(isInObjectStream(dictRef)).toBe(true);
    });

    it('only excludes the catalog and the encryption dictionary of an encrypted document', async () => {
      const { context, catalogRef, pageTreeRef, pageRef, dictRef } =
        buildDocument();
      const encryptRef = encrypt(context);

      const { isInObjectStream } = await saveAndLocateObjects(context);

      expect(isInObjectStream(encryptRef)).toBe(false);
      expect(isInObjectStream(catalogRef)).toBe(false);
      expect(isInObjectStream(pageTreeRef)).toBe(true);
      expect(isInObjectStream(pageRef)).toBe(true);
      expect(isInObjectStream(dictRef)).toBe(true);
    });

    it('recognizes the catalog of an encrypted document by its reference', async () => {
      const { context, pageTreeRef } = buildDocument();
      // A plain dictionary, not a PDFCatalog
      const catalogRef = context.register(
        context.obj({ Type: 'Catalog', Pages: pageTreeRef }),
      );
      context.trailerInfo.Root = catalogRef;
      encrypt(context);

      const { isInObjectStream } = await saveAndLocateObjects(context);

      expect(isInObjectStream(catalogRef)).toBe(false);
    });

    it('excludes all objects if the document is encrypted with an unknown key', async () => {
      const { context } = buildDocument();
      const encryptRef = encrypt(context);
      context.security = undefined;

      const { entries, isInObjectStream } = await saveAndLocateObjects(context);

      expect(isInObjectStream(encryptRef)).toBe(false);
      expect(entries.filter((entry) => entry.inObjectStream)).toEqual([]);
    });

    it('includes the catalog if the encryption dictionary does not exist', async () => {
      const { context, catalogRef } = buildDocument();
      context.trailerInfo.Encrypt = PDFRef.of(9000);

      const { isInObjectStream } = await saveAndLocateObjects(context);

      expect(isInObjectStream(catalogRef)).toBe(true);
    });

    it('excludes signature dictionaries', async () => {
      const { context } = buildDocument();
      const signatureRef = context.register(context.obj({ Type: 'Sig' }));

      const { isInObjectStream } = await saveAndLocateObjects(context);

      expect(isInObjectStream(signatureRef)).toBe(false);
    });
  });
});
