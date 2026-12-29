import fs from 'fs';

import { asUint8Array } from '../../asUint8Array';

import {
  arrayAsString,
  CharCodes,
  decodePDFRawStream,
  mergeIntoTypedArray,
  PDFCatalog,
  PDFDict,
  PDFDocument,
  PDFHeader,
  PDFInvalidObject,
  PDFName,
  PDFNumber,
  PDFPageLeaf,
  PDFPageTree,
  PDFParser,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  ReparseError,
  typedArrayFor,
} from '../../../src/index';

describe('PDFParser', () => {
  const origConsoleWarn = console.warn;

  beforeAll(() => {
    const ignoredWarnings = [
      'Trying to parse invalid object:',
      'Invalid object ref:',
      'Removing parsed object: 0 0 R',
    ];
    console.warn = jest.fn((...args) => {
      const isIgnored = ignoredWarnings.find((iw) => args[0].includes(iw));
      if (!isIgnored) origConsoleWarn(...args);
    });
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterAll(() => {
    console.warn = origConsoleWarn;
  });

  it('throws an error when the PDF is missing a header', async () => {
    const input = `
      I_AM_NOT_A_HEADER
      1 0 obj
        (foobar)
      endobj
    `;
    const parser = PDFParser.forBytesWithOptions(typedArrayFor(input));
    await expect(parser.parseDocument()).rejects.toThrow();
  });

  it("does not throw an error when the 'endobj' keyword is missing", async () => {
    const input = `
      %PDF-1.7
      1 0 obj
        (foobar)
      foo
    `;
    const parser = PDFParser.forBytesWithOptions(typedArrayFor(input));
    const context = await parser.parseDocument();
    expect(context.lookup(PDFRef.of(1))).toBeInstanceOf(PDFString);
  });

  // https://github.com/cantoo-scribe/pdf-lib/issues/63
  it('recovers a truncated file whose last object never closes', async () => {
    const input = `
      %PDF-1.7
      1 0 obj
        (foobar)
      endobj
      2 0 obj
        << /Length )) /Broken
    `;
    const parser = PDFParser.forBytesWithOptions(typedArrayFor(input));
    const context = await parser.parseDocument();

    // the complete object survives, the truncated fragment is discarded
    expect(context.lookup(PDFRef.of(1))).toBeInstanceOf(PDFString);
    expect(context.lookup(PDFRef.of(2))).toBeUndefined();
  });

  it('still reads the trailer that follows an unterminated object', async () => {
    const input = `
      %PDF-1.7
      1 0 obj
        << /Type /Catalog /Pages 3 0 R >>
      endobj
      2 0 obj
        << /Length )) /Broken
      xref
      0 1
      0000000000 65535 f
      trailer
      << /Size 3 /Root 1 0 R >>
      startxref
      9
      %%EOF
    `;
    const parser = PDFParser.forBytesWithOptions(typedArrayFor(input));
    const context = await parser.parseDocument();

    expect(context.lookup(PDFRef.of(2))).toBeUndefined();
    expect(context.trailerInfo.Root).toBe(PDFRef.of(1));
    expect(context.trailerInfo.Size).toBeDefined();
  });

  // https://github.com/cantoo-scribe/pdf-lib/issues/64
  it('recovers when an xref subsection header is missing its second int', async () => {
    const input = `
      %PDF-1.7
      1 0 obj
        (foobar)
      endobj
      xref
      0 2
      0000000000 65535 f
      0000000009 00000 n
      2
      trailer
      << /Size 2 /Root 1 0 R >>
      startxref
      52
      %%EOF
    `;
    const parser = PDFParser.forBytesWithOptions(typedArrayFor(input));
    const context = await parser.parseDocument();

    expect(context.lookup(PDFRef.of(1))).toBeInstanceOf(PDFString);
    expect(context.trailerInfo.Root).toBeDefined();
  });

  it('handles invalid binary comments after header', async () => {
    const input = mergeIntoTypedArray(
      '%PDF-1.7\n',
      new Uint8Array([128, 1, 2, 3, 4, 5, 129, 130, 131, CharCodes.Newline]),
      '1 0 obj\n',
      ' . (foobar)\n',
      'endobj',
    );
    const parser = PDFParser.forBytesWithOptions(typedArrayFor(input));
    const context = await parser.parseDocument();
    expect(context.enumerateIndirectObjects().length).toBe(1);
  });

  it('handles invalid binary comments with missing newline after header', async () => {
    const input = mergeIntoTypedArray(
      '%PDF-1.7\n',
      new Uint8Array([142, 1, 2, 3, 4, 5, 129, 130, 131]),
      '1 0 obj\n',
      ' . (foobar)\n',
      'endobj',
    );
    const parser = PDFParser.forBytesWithOptions(typedArrayFor(input));
    const context = await parser.parseDocument();
    expect(context.enumerateIndirectObjects().length).toBe(1);
  });

  it('does not stall when stuff follows the last %%EOL', async () => {
    const input = `
      %PDF-1.7
      1 0 obj
        (foobar)
      endobj
      startxref
      127
      %%EOL
      @@@@@@@@@@@@@@@@@@
    `;
    const parser = PDFParser.forBytesWithOptions(typedArrayFor(input));
    const context = await parser.parseDocument();
    expect(context.enumerateIndirectObjects().length).toBe(1);
  });

  it('handles invalid indirect objects', async () => {
    const input = `
    %PDF-1.7
    22 0 obj <</Type/Outlines/First ## 0 R/Last ** 0 R/Count 2>> endobj
  `;
    const parser = PDFParser.forBytesWithOptions(typedArrayFor(input));
    const context = await parser.parseDocument();

    expect(context.enumerateIndirectObjects().length).toBe(1);
    const object = context.lookup(PDFRef.of(22));
    expect(object).toBeInstanceOf(PDFInvalidObject);
  });

  it('throws an error with invalid indirect objects when throwOnInvalidObject=true', async () => {
    const input = `
    %PDF-1.7
    22 0 obj <</Type/Outlines/First ## 0 R/Last ** 0 R/Count 2>> endobj
  `;
    const parser = PDFParser.forBytesWithOptions(
      typedArrayFor(input),
      100,
      true,
    );
    await expect(parser.parseDocument()).rejects.toBeInstanceOf(Error);
  });

  it('handles xref sections with empty subsections', async () => {
    const input = `
    %PDF-1.7
    22 0 obj
      (foo)
    endobj
    xref
    0 0
    trailer
    << >>
    startxref
    21
    %%EOF
  `;
    const parser = PDFParser.forBytesWithOptions(typedArrayFor(input));
    const context = await parser.parseDocument();

    expect(context.enumerateIndirectObjects().length).toBe(1);
    const object = context.lookup(PDFRef.of(22));
    expect(object).toBeInstanceOf(PDFString);
  });

  it('can parse PDF files with comments and stuff preceding the header', async () => {
    const pdfBytes = asUint8Array(
      fs.readFileSync(
        './assets/pdfs/pdf20examples/PDF 2.0 with offset start.pdf',
      ),
    );

    const parser = PDFParser.forBytesWithOptions(pdfBytes);
    const context = await parser.parseDocument();

    expect(context.header).toBeInstanceOf(PDFHeader);
    expect(context.header.toString()).toEqual('%PDF-2.0\n%');
    expect(context.enumerateIndirectObjects().length).toBe(8);
  });

  it('can parse PDF files with comments stuff following the header', async () => {
    const pdfBytes = asUint8Array(
      fs.readFileSync('./assets/pdfs/stuff_following_header.pdf'),
    );

    const parser = PDFParser.forBytesWithOptions(pdfBytes);
    const context = await parser.parseDocument();

    expect(context.header).toBeInstanceOf(PDFHeader);
    expect(context.header.toString()).toEqual('%PDF-1.4\n%');
    expect(context.enumerateIndirectObjects().length).toBe(12);
  });

  it('can parse PDF files with missing xref table, trailer dict, and trailer', async () => {
    const pdfBytes = asUint8Array(
      fs.readFileSync('./assets/pdfs/missing_xref_trailer_dict.pdf'),
    );

    const parser = PDFParser.forBytesWithOptions(pdfBytes);
    const context = await parser.parseDocument();

    expect(context.header).toBeInstanceOf(PDFHeader);
    expect(context.header.toString()).toEqual('%PDF-2.0\n%');
    expect(context.enumerateIndirectObjects().length).toBe(8);
  });

  it('can parse PDF files with invalid xref table', async () => {
    const pdfBytes = asUint8Array(fs.readFileSync('./assets/pdfs/normal.pdf'));

    const parser = PDFParser.forBytesWithOptions(pdfBytes);
    const context = await parser.parseDocument();

    expect(context.header).toBeInstanceOf(PDFHeader);
    expect(context.header.toString()).toEqual('%PDF-1.3\n%');
    expect(context.enumerateIndirectObjects().length).toBe(108);
  });

  it('can parse PDF files without object streams or update sections', async () => {
    const pdfBytes = asUint8Array(fs.readFileSync('./assets/pdfs/normal.pdf'));

    const parser = PDFParser.forBytesWithOptions(pdfBytes);
    const context = await parser.parseDocument();

    expect(context.header).toBeInstanceOf(PDFHeader);
    expect(context.header.toString()).toEqual('%PDF-1.3\n%');
    expect(context.enumerateIndirectObjects().length).toBe(108);
  });

  it('can parse PDF files with update sections', async () => {
    const pdfBytes = asUint8Array(
      fs.readFileSync('./assets/pdfs/with_update_sections.pdf'),
    );

    const parser = PDFParser.forBytesWithOptions(pdfBytes);
    const context = await parser.parseDocument();

    expect(context.header).toBeInstanceOf(PDFHeader);
    expect(context.header.toString()).toEqual('%PDF-1.7\n%');
    // has lots of deleted objects...
    expect(context.enumerateIndirectObjects().length).toBe(138);
  });

  it('can parse PDF files with comments', async () => {
    const pdfBytes = asUint8Array(
      fs.readFileSync('./assets/pdfs/with_comments.pdf'),
    );

    const parser = PDFParser.forBytesWithOptions(pdfBytes);
    const context = await parser.parseDocument();

    expect(context.header).toBeInstanceOf(PDFHeader);
    expect(context.header.toString()).toEqual('%PDF-1.7\n%');
    expect(context.enumerateIndirectObjects().length).toBe(145);
  });

  it('prevents double parsing', async () => {
    const pdfBytes = asUint8Array(fs.readFileSync('./assets/pdfs/normal.pdf'));

    const parser = PDFParser.forBytesWithOptions(pdfBytes);

    await expect(parser.parseDocument()).resolves.not.toThrow();
    await expect(parser.parseDocument()).rejects.toThrow(
      new ReparseError('PDFParser', 'parseDocument'),
    );
  });

  it('can parse PDF files with binary jibberish between indirect objects', async () => {
    const pdfBytes = asUint8Array(fs.readFileSync('./assets/pdfs/giraffe.pdf'));

    const parser = PDFParser.forBytesWithOptions(pdfBytes);
    const context = await parser.parseDocument();

    expect(context.header).toBeInstanceOf(PDFHeader);
    expect(context.header.toString()).toEqual('%PDF-1.6\n%');
    expect(context.enumerateIndirectObjects().length).toBe(22);
  });

  it('can fix incorrect values for /Root', async () => {
    const pdfBytes = asUint8Array(
      fs.readFileSync('./assets/pdfs/invalid_root_ref.pdf'),
    );

    const parser = PDFParser.forBytesWithOptions(pdfBytes);
    const context = await parser.parseDocument();

    expect(context.header).toBeInstanceOf(PDFHeader);
    expect(context.header.toString()).toEqual('%PDF-1.5\n%');
    expect(context.trailerInfo.Root).toBe(PDFRef.of(2, 0));
    // the pdf has many.. many errors, not sure if 29 is actually the right number..
    expect(context.enumerateIndirectObjects().length).toBe(29);
  });

  describe('when structure nodes have no /Type', () => {
    const pdfFromObjects = (objects: string[], root = 1) => {
      const chunks = ['%PDF-1.4\n'];
      objects.forEach((body, idx) => {
        chunks.push(`${idx + 1} 0 obj\n${body}\nendobj\n`);
      });
      chunks.push(
        `trailer\n<< /Size ${objects.length + 1} /Root ${root} 0 R >>\n%%EOF\n`,
      );
      return typedArrayFor(chunks.join(''));
    };

    const pageTree = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
    const pageLeaf =
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> >>';

    it('reads the dictionary /Root points at as the catalog', async () => {
      const doc = await PDFDocument.load(
        pdfFromObjects(['<< /Pages 2 0 R >>', pageTree, pageLeaf]),
        { updateMetadata: false },
      );

      expect(doc.catalog).toBeInstanceOf(PDFCatalog);
      expect(doc.getPages().map((page) => page.getSize())).toEqual([
        { width: 200, height: 300 },
      ]);
    });

    it('reads a page tree and pages with no /Type', async () => {
      const doc = await PDFDocument.load(
        pdfFromObjects([
          '<< /Type /Catalog /Pages 2 0 R >>',
          '<< /Kids [3 0 R] /Count 1 >>',
          '<< /Parent 2 0 R /MediaBox [0 0 400 500] /Resources << >> >>',
        ]),
        { updateMetadata: false },
      );

      expect(doc.catalog.Pages()).toBeInstanceOf(PDFPageTree);
      expect(doc.getPageCount()).toBe(1);
      expect(doc.getPage(0).getSize()).toEqual({ width: 400, height: 500 });
      expect(doc.getPage(0).node).toBeInstanceOf(PDFPageLeaf);
    });

    it('opens a document whose catalog, page tree and page all lack /Type', async () => {
      const doc = await PDFDocument.load(
        pdfFromObjects([
          '<< /Pages 2 0 R >>',
          '<< /Kids [3 0 R] /Count 1 >>',
          '<< /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> >>',
        ]),
        { updateMetadata: false },
      );

      expect(doc.catalog).toBeInstanceOf(PDFCatalog);
      expect(doc.catalog.Pages()).toBeInstanceOf(PDFPageTree);
      expect(doc.getPage(0).node).toBeInstanceOf(PDFPageLeaf);
      expect(doc.getPageCount()).toBe(1);
    });

    it('writes the missing /Type entries when the document is saved', async () => {
      const doc = await PDFDocument.load(
        pdfFromObjects([
          '<< /Pages 2 0 R >>',
          '<< /Kids [3 0 R] /Count 1 >>',
          '<< /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> >>',
        ]),
        { updateMetadata: false },
      );
      const saved = arrayAsString(await doc.save({ useObjectStreams: false }));

      expect(saved).toContain('/Type /Catalog');
      expect(saved).toContain('/Type /Pages');
      expect(saved).toContain('/Type /Page');
      const reloaded = await PDFDocument.load(typedArrayFor(saved), {
        updateMetadata: false,
      });
      expect(reloaded.getPageCount()).toBe(1);
    });

    it('still decrypts the strings in the catalog', async () => {
      const original = await PDFDocument.create();
      original.addPage();
      original.catalog.set(PDFName.of('Lang'), PDFString.of('fr-FR'));
      original.encrypt({ userPassword: 'secret' });

      const pdf = arrayAsString(
        await original.save({ useObjectStreams: false }),
      );
      const damaged = pdf.replace('/Type /Catalog', '');
      expect(damaged).not.toBe(pdf);

      const doc = await PDFDocument.load(typedArrayFor(damaged), {
        password: 'secret',
      });

      expect(doc.getPageCount()).toBe(1);
      const lang = doc.catalog.lookup(PDFName.of('Lang')) as PDFString;
      expect(lang.decodeText()).toBe('fr-FR');
    });

    it('recovers /Root when the catalog has no /Type', async () => {
      const doc = await PDFDocument.load(
        pdfFromObjects(
          [
            '<< /Foo /Bar >>',
            '<< /Pages 3 0 R >>',
            '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
            '<< /Type /Page /Parent 3 0 R /MediaBox [0 0 200 300] /Resources << >> >>',
          ],
          1,
        ),
        { updateMetadata: false },
      );

      expect(doc.context.trailerInfo.Root).toBe(PDFRef.of(2));
      expect(doc.getPageCount()).toBe(1);
    });

    it('prefers a real /Catalog over a later catalog-like decoy', async () => {
      const doc = await PDFDocument.load(
        pdfFromObjects(
          [
            '<< /Foo /Bar >>',
            '<< /Type /Catalog /Pages 3 0 R >>',
            '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
            '<< /Type /Page /Parent 3 0 R /MediaBox [0 0 200 300] /Resources << >> >>',
            '<< /Pages 6 0 R >>',
            '<< /Kids [] /Count 0 >>',
          ],
          1,
        ),
        { updateMetadata: false },
      );

      expect(doc.context.trailerInfo.Root).toBe(PDFRef.of(2));
      expect(doc.getPageCount()).toBe(1);
    });

    it('does not rewrite a non-page Kids dictionary into a page', async () => {
      const doc = await PDFDocument.load(
        pdfFromObjects([
          '<< /Type /Catalog /Pages 2 0 R >>',
          '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 1 >>',
          '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> >>',
          '<< /Type /Annot /Subtype /Text /Rect [0 0 10 10] >>',
        ]),
        { updateMetadata: false },
      );

      const annot = doc.context.lookup(PDFRef.of(4), PDFDict);
      expect(annot.get(PDFName.of('Type'))).toBe(PDFName.of('Annot'));
      expect(doc.getPageCount()).toBe(1);
    });

    it('keeps a valid /Root when another /Catalog appears later', async () => {
      const doc = await PDFDocument.load(
        pdfFromObjects(
          [
            '<< /Type /Catalog /Pages 2 0 R >>',
            '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
            '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> >>',
            '<< /Type /Catalog /Pages 5 0 R >>',
            '<< /Type /Pages /Kids [] /Count 0 >>',
          ],
          1,
        ),
        { updateMetadata: false },
      );

      expect(doc.context.trailerInfo.Root).toBe(PDFRef.of(1));
      expect(doc.getPageCount()).toBe(1);
    });

    it('does not keep a catalog-like decoy /Root when a real /Catalog exists', async () => {
      const doc = await PDFDocument.load(
        pdfFromObjects(
          [
            '<< /Type /Catalog /Pages 2 0 R >>',
            '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
            '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> >>',
            '<< /Pages 5 0 R >>',
            '<< /Kids [] /Count 0 >>',
          ],
          4,
        ),
        { updateMetadata: false },
      );

      expect(doc.context.trailerInfo.Root).toBe(PDFRef.of(1));
      expect(doc.getPageCount()).toBe(1);
    });

    it('does not rewrite an untyped widget or field listed in /Kids', async () => {
      const doc = await PDFDocument.load(
        pdfFromObjects([
          '<< /Type /Catalog /Pages 2 0 R >>',
          '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 1 >>',
          '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> >>',
          '<< /Parent 3 0 R /Subtype /Widget /Rect [0 0 10 10] >>',
          '<< /FT /Tx /T (name) /Kids [6 0 R] /Parent 2 0 R >>',
          '<< /Parent 5 0 R /Subtype /Widget /Rect [0 0 10 10] >>',
        ]),
        { updateMetadata: false },
      );

      const widget = doc.context.lookup(PDFRef.of(4), PDFDict);
      const field = doc.context.lookup(PDFRef.of(5), PDFDict);
      expect(widget.get(PDFName.of('Type'))).toBeUndefined();
      expect(field.get(PDFName.of('Type'))).toBeUndefined();
      expect(widget).not.toBeInstanceOf(PDFPageLeaf);
      expect(field).not.toBeInstanceOf(PDFPageTree);
      expect(doc.getPageCount()).toBe(1);
    });
  });

  it("can parse files containing indirect objects missing their 'endobj' keyword", async () => {
    const pdfBytes = asUint8Array(
      fs.readFileSync('./assets/pdfs/missing_endobj_keyword.pdf'),
    );

    const parser = PDFParser.forBytesWithOptions(pdfBytes);
    const context = await parser.parseDocument();

    expect(context.header).toBeInstanceOf(PDFHeader);
    expect(context.header.toString()).toEqual('%PDF-1.3\n%');
    expect(context.enumerateIndirectObjects().length).toBe(7);
  });

  it("can parse files with containing large arrays with most 'null' values", async () => {
    const pdfBytes = asUint8Array(
      fs.readFileSync('./assets/pdfs/bixby_guide.pdf'),
    );

    const parser = PDFParser.forBytesWithOptions(pdfBytes);
    const context = await parser.parseDocument();

    expect(context.header).toBeInstanceOf(PDFHeader);
    expect(context.header.toString()).toEqual('%PDF-1.4\n%');

    const objects = context.enumerateIndirectObjects();
    // 1 less than Size
    expect(objects.length).toBe(26237);
    expect(
      objects.filter(([_ref, obj]) => obj instanceof PDFPageLeaf).length,
    ).toBe(176);
  });

  it('can parse files with invalid stream EOLs: "stream \r\n', async () => {
    const pdfBytes = asUint8Array(
      fs.readFileSync('./assets/pdfs/with_invalid_stream_EOL.pdf'),
    );

    const parser = PDFParser.forBytesWithOptions(pdfBytes);
    const context = await parser.parseDocument();

    expect(context.header).toBeInstanceOf(PDFHeader);
    expect(context.header.toString()).toEqual('%PDF-1.3\n%');

    const objects = context.enumerateIndirectObjects();
    expect(objects.length).toBe(11);
    expect(
      objects.filter(([_ref, obj]) => obj instanceof PDFPageLeaf).length,
    ).toBe(2);
  });

  it('handles updated PDFs missing newline after %%EOF marker', async () => {
    const input = `
    %PDF-1.7
    22 0 obj
      (foo)
    endobj
    xref
    0 0
    trailer
    << >>
    startxref
    21
    %%EOF28 0 obj
    << /Foo /Bar >>
    endobj
    xref
    0 0
    trailer
    << >>
    startxref
    21
    %%EOF
  `;
    const parser = PDFParser.forBytesWithOptions(typedArrayFor(input));
    const context = await parser.parseDocument();

    expect(context.enumerateIndirectObjects().length).toBe(2);
    const object22 = context.lookup(PDFRef.of(22));
    expect(object22).toBeInstanceOf(PDFString);
    const object28 = context.lookup(PDFRef.of(28));
    expect(object28).toBeInstanceOf(PDFDict);
  });

  it('handles updated PDFs with comments preceding %%EOF marker', async () => {
    const input = `
    %PDF-1.7
    22 0 obj
      (foo)
    endobj
    xref
    0 0
    trailer
    << >>
    startxref
    21
    %%EOF28 0 obj
    << /Foo /Bar >>
    endobj
    xref
    0 0
    trailer
    << >>
    startxref
    21 % Foo
    % Bar
    %%EOF
  `;
    const parser = PDFParser.forBytesWithOptions(typedArrayFor(input));
    const context = await parser.parseDocument();

    expect(context.enumerateIndirectObjects().length).toBe(2);
    const object22 = context.lookup(PDFRef.of(22));
    expect(object22).toBeInstanceOf(PDFString);
    const object28 = context.lookup(PDFRef.of(28));
    expect(object28).toBeInstanceOf(PDFDict);
  });

  it('removes indirect objects with objectNumber=0', async () => {
    const input = `
    %PDF-1.7
    1 0 obj
      (foo)
    endobj
    0 0 obj
      (bar)
    endobj
    2 0 obj
      (baz)
    endobj
    %%EOF
  `;
    const parser = PDFParser.forBytesWithOptions(typedArrayFor(input));
    const context = await parser.parseDocument();

    expect(context.enumerateIndirectObjects().length).toBe(2);
    const object1 = context.lookup(PDFRef.of(1));
    expect(object1).toBeInstanceOf(PDFString);
    const object0 = context.lookup(PDFRef.of(0));
    expect(object0).toBe(undefined);
    const object2 = context.lookup(PDFRef.of(2));
    expect(object2).toBeInstanceOf(PDFString);
  });

  it('preserves pdfBytes when created for incremental update', async () => {
    const pdfBytes = asUint8Array(
      fs.readFileSync('./assets/pdfs/bixby_guide.pdf'),
    );

    const parser = PDFParser.forBytesWithOptions(
      pdfBytes,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
    );
    const context = await parser.parseDocument();

    expect(context.pdfFileDetails.originalBytes).toBeDefined();
    expect(context.pdfFileDetails.originalBytes?.toString()).toEqual(
      pdfBytes.toString(),
    );
  });

  describe('objects after an inline header comment', () => {
    const drawing = '40 40 120 60 re f\n';

    function makePdf({
      prefix = '%%ULC:1.01.01 ',
      generation = 0,
    }: { prefix?: string; generation?: number } = {}) {
      let text = `%PDF-1.7\n${prefix}`;
      const offsets: number[] = [0];
      const objects = [
        `<< /Length ${drawing.length} >>\nstream\n${drawing}endstream`,
        '<< /Type /Catalog /Pages 3 0 R >>',
        '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
        `<< /Type /Page /Parent 3 0 R /MediaBox [0 0 200 140] /Resources << >> /Contents 1 ${generation} R >>`,
      ];
      objects.forEach((body, index) => {
        offsets.push(text.length);
        text += `${index + 1} ${index === 0 ? generation : 0} obj\n${body}\nendobj\n`;
      });
      const xref = text.length;
      text += 'xref\n0 5\n0000000000 65535 f \n';
      for (let id = 1; id <= 4; id++) {
        const gen = id === 1 ? generation : 0;
        text += `${String(offsets[id]).padStart(10, '0')} ${String(gen).padStart(5, '0')} n \n`;
      }
      text += `trailer\n<< /Size 5 /Root 2 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      return typedArrayFor(text);
    }

    async function load(bytes: Uint8Array) {
      return PDFDocument.load(bytes, {
        updateMetadata: false,
        throwOnInvalidObject: true,
      });
    }

    function hasDrawing(doc: PDFDocument) {
      const stream = doc.getPage(0).node.Contents();
      return (
        stream instanceof PDFRawStream &&
        arrayAsString(decodePDFRawStream(stream).decode()) === drawing
      );
    }

    it.each([
      ['ULC inline content', { prefix: '%%ULC:1.01.01 ' }],
      ['another inline vendor comment', { prefix: '% AnyVendor ' }],
      ['comment terminated before object', { prefix: '%%ULC:1.01.01\n' }],
      ['nonzero generation', { prefix: '%%ULC:1.01.01 ', generation: 2 }],
      ['tabs between header tokens', { prefix: '%%ULC:1.01.01\t' }],
      // Prose that mentions an object header must stay a comment.
      ['prose mention of N G obj', { prefix: '% see 12 0 obj for details\n' }],
      // Trailing digit + next-line `0 obj` must NOT be glued into a header.
      ['digit at end of comment line', { prefix: '% revision 1\n' }],
    ])('%s', async (_name, options) => {
      const bytes = makePdf(options);
      const original = bytes.slice();
      expect(hasDrawing(await load(bytes))).toBe(true);
      expect(bytes).toEqual(original);
    });

    it('recovers when object body starts on the same line as obj', async () => {
      // Force `1 0 obj<<...` on the comment line (no newline after obj).
      const drawingLen = drawing.length;
      let text = `%PDF-1.7\n%%ULC:1.01.01 1 0 obj<< /Length ${drawingLen} >>\nstream\n${drawing}endstream\nendobj\n`;
      const offsets = [0, '%PDF-1.7\n%%ULC:1.01.01 '.length];
      for (const [id, body] of [
        [2, '<< /Type /Catalog /Pages 3 0 R >>'],
        [3, '<< /Type /Pages /Kids [4 0 R] /Count 1 >>'],
        [
          4,
          '<< /Type /Page /Parent 3 0 R /MediaBox [0 0 200 140] /Resources << >> /Contents 1 0 R >>',
        ],
      ] as const) {
        offsets[id] = text.length;
        text += `${id} 0 obj\n${body}\nendobj\n`;
      }
      const xref = text.length;
      text += 'xref\n0 5\n0000000000 65535 f \n';
      for (let id = 1; id <= 4; id++) {
        text += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
      }
      text += `trailer\n<< /Size 5 /Root 2 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      expect(hasDrawing(await load(typedArrayFor(text)))).toBe(true);
    });

    it('does not glue a comment trailing digit to a next-line header fragment', async () => {
      // With skipWhitespace() (crosses newlines), `% n 9` + `\n0 obj<<...`
      // would be misread as object 9. Same-line whitespace must not do that.
      const text = `%PDF-1.7
% n 9
0 obj<< /Type /Bogus >>
endobj
1 0 obj<< /Length ${drawing.length} >>
stream
${drawing}endstream
endobj
2 0 obj<< /Type /Catalog /Pages 3 0 R >>
endobj
3 0 obj<< /Type /Pages /Kids [4 0 R] /Count 1 >>
endobj
4 0 obj<< /Type /Page /Parent 3 0 R /MediaBox [0 0 200 140] /Resources << >> /Contents 1 0 R >>
endobj
trailer
<< /Size 5 /Root 2 0 R >>
startxref
0
%%EOF
`;
      const doc = await PDFDocument.load(typedArrayFor(text), {
        updateMetadata: false,
        throwOnInvalidObject: false,
      });
      expect(doc.context.lookup(PDFRef.of(9))).toBeUndefined();
      expect(hasDrawing(doc)).toBe(true);
    });

    it('does not alter comment skipping while parsing object values', async () => {
      // Comments inside dicts must still run to EOL even if they mention
      // "N G obj" or "obj/Name" — the inline-header heuristic is top-level only.
      const text = `%PDF-1.7
1 0 obj
<< /Length ${drawing.length} >>
stream
${drawing}endstream
endobj
2 0 obj
<< /Type /Catalog /Pages 3 0 R % was 9 0 obj
>>
endobj
3 0 obj
<< /Type /Pages /Kids [4 0 R] /Count 1 % see 1 0 obj/Contents
>>
endobj
4 0 obj
<< /Type /Page /Parent 3 0 R /MediaBox [0 0 200 140] /Resources << >> /Contents 1 0 R >>
endobj
trailer
<< /Size 5 /Root 2 0 R >>
startxref
0
%%EOF
`;
      const doc = await load(typedArrayFor(text));
      expect(doc.context.lookup(PDFRef.of(9))).toBeUndefined();
      expect(hasDrawing(doc)).toBe(true);
    });

    it('recovers an inline vendor comment between top-level objects', async () => {
      const text = `%PDF-1.7
1 0 obj
<< /Length ${drawing.length} >>
stream
${drawing}endstream
endobj
%%ULC:1.01.01 2 0 obj
<< /Type /Catalog /Pages 3 0 R >>
endobj
3 0 obj
<< /Type /Pages /Kids [4 0 R] /Count 1 >>
endobj
4 0 obj
<< /Type /Page /Parent 3 0 R /MediaBox [0 0 200 140] /Resources << >> /Contents 1 0 R >>
endobj
trailer
<< /Size 5 /Root 2 0 R >>
startxref
0
%%EOF
`;
      expect(hasDrawing(await load(typedArrayFor(text)))).toBe(true);
    });

    it('retains the drawing after save and copyPages', async () => {
      const doc = await load(makePdf());
      expect(hasDrawing(await load(await doc.save()))).toBe(true);
      const copy = await PDFDocument.create();
      for (const page of await copy.copyPages(doc, [0])) copy.addPage(page);
      expect(hasDrawing(await load(await copy.save()))).toBe(true);
    });
  });

  it('recovers a forward indirect /Length stream whose body contains endstream', async () => {
    const content = 'BT /F1 12 Tf 20 100 Td (See endstream here) Tj ET';
    const pdf = [
      '%PDF-1.7',
      '1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj',
      '2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj',
      '3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R>> endobj',
      '4 0 obj <</Length 5 0 R>>',
      'stream',
      `${content}\nendstream`,
      'endobj',
      `5 0 obj ${content.length} endobj`,
      'trailer <</Root 1 0 R /Size 6>>',
      '%%EOF',
    ].join('\n');

    const context = await PDFParser.forBytesWithOptions(
      typedArrayFor(pdf),
    ).parseDocument();
    const stream = context.lookup(PDFRef.of(4), PDFStream) as PDFRawStream;

    expect(stream.getContentsString()).toBe(content);
  });

  it('recovers a forward indirect /Length stream whose body contains stream', async () => {
    const content = 'BT (A stream of text) Tj ET';
    const pdf = [
      '%PDF-1.7',
      '1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj',
      '2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj',
      '3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R>> endobj',
      '4 0 obj <</Length 5 0 R>>',
      'stream',
      `${content}\nendstream`,
      'endobj',
      `5 0 obj ${content.length} endobj`,
      'trailer <</Root 1 0 R /Size 6>>',
      '%%EOF',
    ].join('\n');

    const context = await PDFParser.forBytesWithOptions(
      typedArrayFor(pdf),
    ).parseDocument();
    const stream = context.lookup(PDFRef.of(4), PDFStream) as PDFRawStream;

    expect(stream.getContentsString()).toBe(content);
  });

  it('keeps the last byte of a forward indirect /Length stream ending in 0x0D', async () => {
    const content = 'BT /F1 12 Tf 72 712 Td (Hello) Tj ET\r';
    const pdf = [
      '%PDF-1.7',
      '1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj',
      '2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj',
      '3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R>> endobj',
      '4 0 obj <</Length 5 0 R>>',
      'stream',
      `${content}\nendstream`,
      'endobj',
      `5 0 obj ${content.length} endobj`,
      'trailer <</Root 1 0 R /Size 6>>',
      '%%EOF',
    ].join('\n');

    const context = await PDFParser.forBytesWithOptions(
      typedArrayFor(pdf),
    ).parseDocument();
    const stream = context.lookup(PDFRef.of(4), PDFStream) as PDFRawStream;

    expect(stream.contents.length).toBe(content.length);
    expect(stream.contents[stream.contents.length - 1]).toBe(0x0d);
  });

  it('preserves trailing 0x0D bytes on indirect /Length streams in with_large_page_count.pdf', async () => {
    const pdfBytes = asUint8Array(
      fs.readFileSync('./assets/pdfs/with_large_page_count.pdf'),
    );
    const context =
      await PDFParser.forBytesWithOptions(pdfBytes).parseDocument();

    for (const objNum of [179, 802, 6815]) {
      const stream = context.lookup(
        PDFRef.of(objNum),
        PDFStream,
      ) as PDFRawStream;
      const declared = stream.dict.lookup(PDFName.of('Length'), PDFNumber);
      expect(stream.contents.length).toBe(declared.asNumber());
      expect(stream.contents[stream.contents.length - 1]).toBe(0x0d);
    }
  });

  it('prefers the trailer reached via startxref -> /Prev over later unreferenced trailers', async () => {
    const header =
      '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
    const xref1Offset = header.length;
    const section1 =
      'xref\n0 2\n0000000000 65535 f \n0000000009 00000 n \n' +
      'trailer\n<< /Size 2 /Root 1 0 R /ID [ <1111> <2222> ] >>\nstartxref\n0\n%%EOF\n';
    const bogusTrailer = 'trailer\n<< /Size 99 /ID [ <aaaa> <bbbb> ] >>\n';
    const eof = `startxref\n${xref1Offset}\n%%EOF\n`;
    const context = await PDFParser.forBytesWithOptions(
      typedArrayFor(header + section1 + bogusTrailer + eof),
    ).parseDocument();

    expect(context.trailerInfo.Root).toBe(PDFRef.of(1));
    expect(context.trailerInfo.ID?.toString()).toBe('[ <1111> <2222> ]');
  });

  it('keeps incremental updates when EOF startxref points to the newer trailer', async () => {
    const base =
      '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
      '3 0 obj\n<< /Title (Old) >>\nendobj\n';
    const xref1Offset = base.length;
    const rev1 =
      'xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000000 65535 f \n0000000060 00000 n \n' +
      `trailer\n<< /Size 4 /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref1Offset}\n%%EOF\n`;
    const rev2Obj = '4 0 obj\n<< /Title (New) >>\nendobj\n';
    const xref2Offset = base.length + rev1.length + rev2Obj.length;
    const rev2 =
      'xref\n4 1\n0000000000 00000 n \n' +
      `trailer\n<< /Size 5 /Prev ${xref1Offset} /Info 4 0 R >>\nstartxref\n${xref2Offset}\n%%EOF\n`;
    const context = await PDFParser.forBytesWithOptions(
      typedArrayFor(base + rev1 + rev2Obj + rev2),
    ).parseDocument();

    expect(context.trailerInfo.Root).toBe(PDFRef.of(1));
    expect(context.trailerInfo.Info).toBe(PDFRef.of(4));
  });

  it('falls back to sequential trailer merge when a trailing incremental section omits startxref', async () => {
    const base =
      '%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
    const xref1Offset = base.length;
    const rev1 =
      'xref\n0 2\n0000000000 65535 f \n0000000009 00000 n \n' +
      `trailer\n<< /Size 2 /Root 1 0 R >>\nstartxref\n${xref1Offset}\n%%EOF\n`;
    const rev2 =
      '3 0 obj\n<< /Type /Catalog /Pages 4 0 R >>\nendobj\n' +
      'xref\n3 1\n0000000000 00000 n \n' +
      `trailer\n<< /Size 4 /Prev ${xref1Offset} /Root 3 0 R >>\n`;
    const context = await PDFParser.forBytesWithOptions(
      typedArrayFor(base + rev1 + rev2),
    ).parseDocument();

    expect(context.trailerInfo.Root).toBe(PDFRef.of(3));
  });
});
