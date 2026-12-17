import fs from 'fs';

import { asUint8Array } from '../../asUint8Array';

import {
  CharCodes,
  mergeIntoTypedArray,
  PDFDict,
  PDFHeader,
  PDFInvalidObject,
  PDFName,
  PDFNumber,
  PDFPageLeaf,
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

  describe('indirect stream /Length resolution', () => {
    it('resolves a backward-referenced indirect /Length when payload ends in 0x0D', async () => {
      const payload = 'BT /F1 12 Tf 72 712 Td (Hello) Tj ET\r';
      const input = [
        '%PDF-1.7',
        `5 0 obj ${payload.length} endobj`,
        '4 0 obj <</Length 5 0 R>>',
        'stream\r',
        `${payload}\nendstream`,
        'endobj',
        '%%EOF',
      ].join('\n');

      const context = await PDFParser.forBytesWithOptions(
        typedArrayFor(input),
      ).parseDocument();
      const stream = context.lookup(PDFRef.of(4), PDFStream) as PDFRawStream;

      expect(stream).toBeInstanceOf(PDFRawStream);
      expect(stream.contents.length).toBe(payload.length);
      expect(stream.contents[stream.contents.length - 1]).toBe(0x0d);
    });

    it('resolves a forward-referenced indirect /Length immediately after the stream (LF and CRLF)', async () => {
      const payload = 'BT /F1 12 Tf 72 712 Td (Hello) Tj ET\r';

      for (const streamEol of ['\n', '\r\n']) {
        const input =
          '%PDF-1.7\n' +
          '1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj\n' +
          '2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj\n' +
          '3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R>> endobj\n' +
          `4 0 obj <</Length 5 0 R>>\nstream${streamEol}${payload}\nendstream\nendobj\n` +
          `5 0 obj ${payload.length} endobj\n` +
          'trailer <</Root 1 0 R /Size 6>>\n%%EOF\n';

        const context = await PDFParser.forBytesWithOptions(
          typedArrayFor(input),
        ).parseDocument();
        const stream = context.lookup(PDFRef.of(4), PDFStream) as PDFRawStream;

        expect(stream).toBeInstanceOf(PDFRawStream);
        expect(stream.contents.length).toBe(payload.length);
        expect(stream.contents[stream.contents.length - 1]).toBe(0x0d);
      }
    });

    it('resolves a forward-referenced indirect /Length separated by other objects, with embedded endstream or trailing 0x0A', async () => {
      const payloadWithEndstream = 'before endstream after\r';
      const payloadWithTrailingLf = 'line1\n';
      const input =
        '%PDF-1.7\n' +
        `4 0 obj <</Length 8 0 R>>\r\nstream\r\n${payloadWithEndstream}\nendstream\nendobj\n` +
        '6 0 obj (intermediate) endobj\n' +
        `7 0 obj <</Length 9 0 R>>\nstream\n${payloadWithTrailingLf}endstream\nendobj\n` +
        `8 0 obj ${payloadWithEndstream.length} endobj\n` +
        `9 0 obj ${payloadWithTrailingLf.length} endobj\n` +
        '%%EOF\n';

      const context = await PDFParser.forBytesWithOptions(
        typedArrayFor(input),
      ).parseDocument();

      const stream4 = context.lookup(PDFRef.of(4), PDFStream) as PDFRawStream;
      expect(stream4.getContentsString()).toBe(payloadWithEndstream);

      const stream7 = context.lookup(PDFRef.of(7), PDFStream) as PDFRawStream;
      expect(stream7.getContentsString()).toBe(payloadWithTrailingLf);
    });

    it('recovers a forward-referenced stream whose body contains the word "stream"', async () => {
      const payload = 'BT (A stream of text) Tj ET\r';
      const input =
        '%PDF-1.7\n' +
        `4 0 obj <</Length 5 0 R>>\r\nstream\r\n${payload}\nendstream\nendobj\n` +
        `5 0 obj ${payload.length} endobj\n` +
        '%%EOF\n';

      const context = await PDFParser.forBytesWithOptions(
        typedArrayFor(input),
      ).parseDocument();
      const stream = context.lookup(PDFRef.of(4), PDFStream) as PDFRawStream;

      expect(stream.getContentsString()).toBe(payload);
    });

    it('resolves a forward-referenced indirect /Length stored inside an ObjStm and on an ObjStm itself', async () => {
      const payload = 'payload ending with CR\r';
      // Object stream holding object 5 (= payload.length)
      const objStmBody = `5 0 ${payload.length}\r`;
      const firstOffset = 4; // "5 0 "

      const input =
        '%PDF-1.7\n' +
        `4 0 obj <</Length 5 0 R>>\r\nstream\r\n${payload}\nendstream\nendobj\n` +
        `10 0 obj <</Type /ObjStm /N 1 /First ${firstOffset} /Length 11 0 R>>\r\nstream\r\n${objStmBody}\nendstream\nendobj\n` +
        `11 0 obj ${objStmBody.length} endobj\n` +
        '%%EOF\n';

      const context = await PDFParser.forBytesWithOptions(
        typedArrayFor(input),
      ).parseDocument();

      expect(context.lookup(PDFRef.of(5), PDFNumber).asNumber()).toBe(
        payload.length,
      );
      const stream = context.lookup(PDFRef.of(4), PDFStream) as PDFRawStream;
      expect(stream.getContentsString()).toBe(payload);
    });

    it('resolves updated forward indirect /Length across incremental updates', async () => {
      const v1 = 'short\r';
      const v2 = 'much longer updated stream\r';
      const input =
        '%PDF-1.7\n' +
        `4 0 obj <</Length 5 0 R>>\r\nstream\r\n${v1}\nendstream\nendobj\n` +
        `5 0 obj ${v1.length} endobj\n` +
        'trailer <</Size 6>>\nstartxref\n0\n%%EOF\n' +
        `4 0 obj <</Length 5 0 R>>\r\nstream\r\n${v2}\nendstream\nendobj\n` +
        `5 0 obj ${v2.length} endobj\n` +
        'trailer <</Size 6>>\nstartxref\n0\n%%EOF\n';

      const context = await PDFParser.forBytesWithOptions(
        typedArrayFor(input),
      ).parseDocument();
      const stream = context.lookup(PDFRef.of(4), PDFStream) as PDFRawStream;
      expect(stream.getContentsString()).toBe(v2);
    });

    it('falls back gracefully for missing, non-numeric, negative, and out-of-bounds forward indirect /Length', async () => {
      const input =
        '%PDF-1.7\n' +
        '1 0 obj <</Length 99 0 R>>\nstream\nmissing\r\nendstream\nendobj\n' +
        '2 0 obj <</Length 12 0 R>>\nstream\nnonnum\r\nendstream\nendobj\n' +
        '3 0 obj <</Length 13 0 R>>\nstream\nneg\r\nendstream\nendobj\n' +
        '4 0 obj <</Length 14 0 R>>\nstream\noob\r\nendstream\nendobj\n' +
        '12 0 obj (not-a-number) endobj\n' +
        '13 0 obj -10 endobj\n' +
        '14 0 obj 9999999 endobj\n' +
        '%%EOF\n';

      const context = await PDFParser.forBytesWithOptions(
        typedArrayFor(input),
      ).parseDocument();

      expect(
        (
          context.lookup(PDFRef.of(1), PDFStream) as PDFRawStream
        ).getContentsString(),
      ).toBe('missing\r');
      expect(
        (
          context.lookup(PDFRef.of(2), PDFStream) as PDFRawStream
        ).getContentsString(),
      ).toBe('nonnum\r');
      expect(
        (
          context.lookup(PDFRef.of(3), PDFStream) as PDFRawStream
        ).getContentsString(),
      ).toBe('neg\r');
      expect(
        (
          context.lookup(PDFRef.of(4), PDFStream) as PDFRawStream
        ).getContentsString(),
      ).toBe('oob\r');
    });

    it('preserves trailing 0x0D bytes on indirect /Length streams in real PDF fixtures', async () => {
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

    it('does not let an earlier ObjStm with wrong or missing indirect /Length overwrite newer revision objects', async () => {
      const trailer = 'trailer\n<</Root 1 0 R/Size 20>>\nstartxref\n0\n%%EOF\n';

      // Wrong indirect /Length (declared 5, actual 9)
      const wrongLengthPdf =
        '%PDF-1.7\n' +
        '1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n' +
        '2 0 obj\n<</Type/Pages/Kids[]/Count 0>>\nendobj\n' +
        '10 0 obj\n<</Type/ObjStm/N 1/First 4/Length 11 0 R>>\n' +
        'stream\n4 0 (old)\nendstream\nendobj\n' +
        '11 0 obj\n5\nendobj\n' +
        trailer +
        '4 0 obj\n(new)\nendobj\n' +
        trailer;

      const wrongCtx = await PDFParser.forBytesWithOptions(
        typedArrayFor(wrongLengthPdf),
      ).parseDocument();
      expect(String(wrongCtx.lookup(PDFRef.of(4)))).toBe('(new)');

      // Missing indirect /Length
      const missingLengthPdf =
        '%PDF-1.7\n' +
        '1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n' +
        '2 0 obj\n<</Type/Pages/Kids[]/Count 0>>\nendobj\n' +
        '10 0 obj\n<</Type/ObjStm/N 1/First 4/Length 99 0 R>>\n' +
        'stream\n4 0 (old)\nendstream\nendobj\n' +
        trailer +
        '4 0 obj\n(new)\nendobj\n' +
        trailer;

      const missingCtx = await PDFParser.forBytesWithOptions(
        typedArrayFor(missingLengthPdf),
      ).parseDocument();
      expect(String(missingCtx.lookup(PDFRef.of(4)))).toBe('(new)');
    });

    it('does not let an earlier XRef stream with wrong or missing indirect /Length overwrite newer /Root', async () => {
      const makeXRefPdf = (lengthObjLine: string, secondRevision: string) =>
        '%PDF-1.7\n' +
        '1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n' +
        '2 0 obj\n<</Type/Pages/Kids[]/Count 0>>\nendobj\n' +
        '3 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n' +
        '10 0 obj\n<</Type/XRef/Size 1/W[1 1 0]/Root 1 0 R/Length 11 0 R>>\n' +
        'stream\n\x00\x00\nendstream\nendobj\n' +
        lengthObjLine +
        'startxref\n0\n%%EOF\n' +
        secondRevision;

      // Older XRef with missing /Length, newer traditional trailer with /Root 3 0 R
      const missingVsTrailer = makeXRefPdf(
        '',
        'trailer\n<</Root 3 0 R/Size 12>>\nstartxref\n0\n%%EOF\n',
      );
      const ctx1 = await PDFParser.forBytesWithOptions(
        typedArrayFor(missingVsTrailer),
      ).parseDocument();
      expect(ctx1.trailerInfo.Root).toBe(PDFRef.of(3));

      // Older XRef with wrong /Length, newer XRef stream with /Root 3 0 R
      const wrongVsNewXRef = makeXRefPdf(
        '11 0 obj\n99\nendobj\n',
        '20 0 obj\n<</Type/XRef/Size 1/W[1 1 0]/Root 3 0 R/Length 2>>\n' +
          'stream\n\x00\x00\nendstream\nendobj\n' +
          'startxref\n0\n%%EOF\n',
      );
      const ctx2 = await PDFParser.forBytesWithOptions(
        typedArrayFor(wrongVsNewXRef),
      ).parseDocument();
      expect(ctx2.trailerInfo.Root).toBe(PDFRef.of(3));
    });

    it('resolves valid forward indirect /Length on ObjStm and XRef within their section while preserving later revisions', async () => {
      const payload = 'payload ending with CR\r';
      const objStmBody = `4 0 (${payload})\r`;
      const firstOffset = 4; // "4 0 "

      const input =
        '%PDF-1.7\n' +
        '1 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n' +
        '2 0 obj\n<</Type/Pages/Kids[]/Count 0>>\nendobj\n' +
        '3 0 obj\n<</Type/Catalog/Pages 2 0 R>>\nendobj\n' +
        `10 0 obj\n<</Type/ObjStm/N 1/First ${firstOffset}/Length 11 0 R>>\n` +
        `stream\n${objStmBody}\nendstream\nendobj\n` +
        `11 0 obj\n${objStmBody.length}\nendobj\n` +
        '12 0 obj\n<</Type/XRef/Size 1/W[1 1 0]/Root 1 0 R/Length 13 0 R>>\n' +
        'stream\n\x00\x00\nendstream\nendobj\n' +
        '13 0 obj\n2\nendobj\n' +
        'startxref\n0\n%%EOF\n' +
        '4 0 obj\n(newer)\nendobj\n' +
        'trailer\n<</Root 3 0 R/Size 14>>\nstartxref\n0\n%%EOF\n';

      const ctx = await PDFParser.forBytesWithOptions(
        typedArrayFor(input),
      ).parseDocument();
      expect(String(ctx.lookup(PDFRef.of(4)))).toBe('(newer)');
      expect(ctx.trailerInfo.Root).toBe(PDFRef.of(3));
      const objStm = ctx.lookup(PDFRef.of(10), PDFStream) as PDFRawStream;
      expect(objStm.contents.length).toBe(objStmBody.length);
    });

    it('retries parked regular streams when a later revision defines or updates their /Length object', async () => {
      const payload = 'deferred payload\r';
      // Section 1: stream 4 has missing 5 0 R; stream 6 has wrong 7 0 R (5).
      // Section 2: defines 5 0 obj and updates 7 0 obj (top-level and via ObjStm).
      const objStmBody = `7 0 ${payload.length}\r`;
      const input =
        '%PDF-1.7\n' +
        `4 0 obj\n<</Length 5 0 R>>\nstream\n${payload}\nendstream\nendobj\n` +
        `6 0 obj\n<</Length 7 0 R>>\nstream\n${payload}\nendstream\nendobj\n` +
        '7 0 obj\n5\nendobj\n' +
        'startxref\n0\n%%EOF\n' +
        `5 0 obj\n${payload.length}\nendobj\n` +
        `10 0 obj\n<</Type/ObjStm/N 1/First 4/Length ${objStmBody.length}>>\n` +
        `stream\n${objStmBody}\nendstream\nendobj\n` +
        'startxref\n0\n%%EOF\n';

      const ctx = await PDFParser.forBytesWithOptions(
        typedArrayFor(input),
      ).parseDocument();
      expect(
        (
          ctx.lookup(PDFRef.of(4), PDFStream) as PDFRawStream
        ).getContentsString(),
      ).toBe(payload);
      expect(
        (
          ctx.lookup(PDFRef.of(6), PDFStream) as PDFRawStream
        ).getContentsString(),
      ).toBe(payload);
    });

    it('does not quadratically retry unresolved streams across many startxref sections', async () => {
      const sectionCount = 1000;
      const chunks: string[] = ['%PDF-1.7\n', '99998 0 obj\n5\nendobj\n'];
      for (let i = 1; i <= sectionCount; i++) {
        // Alternate missing ref and wrong numeric ref across sections
        const lengthRef = i % 2 === 0 ? '99999 0 R' : '99998 0 R';
        chunks.push(
          `${i} 0 obj\n<</Length ${lengthRef}>>\nstream\nabcdefghij\nendstream\nendobj\n` +
            'startxref\n0\n%%EOF\n',
        );
      }

      const parser = PDFParser.forBytesWithOptions(
        typedArrayFor(chunks.join('')),
      );
      const resolveSpy = jest.spyOn(
        parser as unknown as {
          resolveSingleDeferredStream: (...args: unknown[]) => boolean;
        },
        'resolveSingleDeferredStream',
      );

      const ctx = await parser.parseDocument();
      expect(ctx.lookup(PDFRef.of(1))).toBeInstanceOf(PDFRawStream);
      expect(ctx.lookup(PDFRef.of(sectionCount))).toBeInstanceOf(PDFRawStream);
      // Each unresolved stream is checked once in its own section, never retried
      // on subsequent startxref sections when its /Length target did not change.
      expect(resolveSpy).toHaveBeenCalledTimes(sectionCount);
    });
  });
});
