import { Assets } from '../index.ts';

// @deno-types="../dummy.d.ts"
import {
  degrees,
  ParseSpeeds,
  PDFDocument,
  StandardFonts,
} from '../../../dist/pdf-lib.esm.js';

const createDonorPdf = async () => {
  const pdfDoc = await PDFDocument.create();
  const helveticaFont = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const page = pdfDoc.addPage([500, 500]);

  page.moveTo(50, 225);
  page.setFont(helveticaFont);
  page.setFontSize(50);
  page.drawText('I am upside down!');
  page.setRotation(degrees(180));

  return pdfDoc;
};

const createLinkedDonorPdf = async () => {
  const pdfDoc = await PDFDocument.create();
  const pages = [
    'Click me to jump to the next page',
    'Click me and nothing happens',
    'I should not be copied',
  ].map((text) => {
    const page = pdfDoc.addPage([500, 200]);
    page.drawText(text, { x: 50, y: 100, size: 24 });
    return page;
  });

  for (let idx = 0; idx < 2; idx++) {
    const link = pdfDoc.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [40, 85, 460, 130],
      Border: [0, 0, 2],
      Dest: [pages[idx + 1].ref, 'Fit'],
    });
    pages[idx].node.addAnnot(pdfDoc.context.register(link));
  }

  return pdfDoc;
};

export default async (assets: Assets) => {
  const { pdfs } = assets;

  const pdfDoc = await PDFDocument.load(
    pdfs.with_missing_endstream_eol_and_polluted_ctm,
    { parseSpeed: ParseSpeeds.Fastest },
  );

  const allDonorPdfBytes: Uint8Array[] = [
    assets.pdfs.normal,
    assets.pdfs.with_update_sections,
    assets.pdfs.linearized_with_object_streams,
    assets.pdfs.with_large_page_count,
  ];

  for (let idx = 0, len = allDonorPdfBytes.length; idx < len; idx++) {
    const donorBytes = allDonorPdfBytes[idx];
    const donorPdf = await PDFDocument.load(donorBytes);
    const [donorPage] = await pdfDoc.copyPages(donorPdf, [0]);
    pdfDoc.addPage(donorPage);
  }

  const anotherDonorPdf = await createDonorPdf();
  const [anotherDonorPage] = await pdfDoc.copyPages(anotherDonorPdf, [0]);
  pdfDoc.insertPage(1, anotherDonorPage);

  const linkedDonorPdf = await createLinkedDonorPdf();
  const linkedPages = await pdfDoc.copyPages(linkedDonorPdf, [0, 1]);
  linkedPages.forEach((page) => pdfDoc.addPage(page));

  const savedBytes = await pdfDoc.save();
  const sizeOfCreatedPdf = savedBytes.length;

  let sizeOfAllDonorPdfs = (await anotherDonorPdf.save()).length;
  for (let idx = 0, len = allDonorPdfBytes.length; idx < len; idx++) {
    sizeOfAllDonorPdfs += allDonorPdfBytes[idx].length;
  }

  console.log();
  console.log(
    'Since pdf-lib only copies the minimum necessary resources from a donor PDF needed to show a copied page, the size of the PDF we create from copied pages should be smaller than the size of all the donor PDFs added together:',
  );
  console.log();
  console.log(
    '  sizeOfRecipientPdf / sizeOfAllDonorPdfs = ',
    (sizeOfCreatedPdf / sizeOfAllDonorPdfs).toFixed(2),
  );

  return savedBytes;
};
