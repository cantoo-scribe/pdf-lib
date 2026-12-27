import {
  PDFArray,
  PDFContentStream,
  PDFDocument,
  PDFDropdown,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFOptionList,
  PDFString,
  StandardFonts,
} from '../../../src/index';

const COUNTRIES = [
  ['NO', 'Norway'],
  ['SE', 'Sweden'],
  ['DK', 'Denmark'],
];

const toOpt = (pairs: string[][]) =>
  pairs.map(([value, display]) => ({
    value: PDFString.of(value),
    display: PDFString.of(display),
  }));

const createFields = async (pairs = COUNTRIES) => {
  const pdfDoc = await PDFDocument.create();
  const page = pdfDoc.addPage();
  const form = pdfDoc.getForm();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const dropdown = form.createDropdown('dropdown');
  dropdown.acroField.setOptions(toOpt(pairs));
  dropdown.addToPage(page, { font });

  const optionList = form.createOptionList('optionList');
  optionList.acroField.setOptions(toOpt(pairs));
  optionList.addToPage(page, { font, y: 100, height: 200 });

  return { pdfDoc, font, dropdown, optionList };
};

/** The decoded `/V` entry, exactly as it is stored in the field. */
const storedValue = (field: PDFDropdown | PDFOptionList) => {
  const V = field.acroField.dict.lookup(PDFName.of('V'));
  if (V instanceof PDFArray) {
    return V.asArray().map((v) => (v as PDFHexString).decodeText());
  }
  return (V as PDFHexString | undefined)?.decodeText();
};

/** The `/I` entry of the field. */
const storedIndices = (field: PDFDropdown | PDFOptionList) =>
  field.acroField.dict
    .lookupMaybe(PDFName.of('I'), PDFArray)
    ?.asArray()
    .map((i) => (i as PDFNumber).asNumber());

/** The operators that draw the field's only widget. */
const drawnOperators = (field: PDFDropdown | PDFOptionList) => {
  const [widget] = field.acroField.getWidgets();
  const stream = widget.dict.context.lookup(
    widget.getNormalAppearance(),
  ) as PDFContentStream;
  return Buffer.from(stream.getUnencodedContents()).toString('latin1');
};

const countHighlights = (optionList: PDFOptionList) =>
  drawnOperators(optionList).split(
    '0.6 0.7568627450980392 0.8549019607843137 rg',
  ).length - 1;

describe('choice fields with [export display] options', () => {
  describe('reading options', () => {
    it('keeps returning the display texts from getOptions()', async () => {
      const { dropdown, optionList } = await createFields();
      const displays = ['Norway', 'Sweden', 'Denmark'];
      expect(dropdown.getOptions()).toEqual(displays);
      expect(optionList.getOptions()).toEqual(displays);
    });

    it('returns the export values in the same order as getOptions()', async () => {
      const { dropdown, optionList } = await createFields();
      expect(dropdown.getExportValues()).toEqual(['NO', 'SE', 'DK']);
      expect(optionList.getExportValues()).toEqual(['NO', 'SE', 'DK']);
    });

    it('returns the option itself when it has no separate export value', async () => {
      const { dropdown, optionList } = await createFields();
      dropdown.setOptions(['Mars', 'Venus']);
      optionList.setOptions(['Mars', 'Venus']);
      expect(dropdown.getExportValues()).toEqual(['Mars', 'Venus']);
      expect(optionList.getExportValues()).toEqual(['Mars', 'Venus']);
    });
  });

  describe('selecting', () => {
    it.each(['Norway', 'NO'])('stores the export value for %s', async (arg) => {
      const { dropdown, optionList } = await createFields();
      dropdown.select(arg);
      optionList.select(arg);
      expect(storedValue(dropdown)).toBe('NO');
      expect(storedValue(optionList)).toBe('NO');
      expect(dropdown.getSelected()).toEqual(['NO']);
      expect(optionList.getSelected()).toEqual(['NO']);
    });

    it('does not make a dropdown editable for a known export value', async () => {
      const { dropdown } = await createFields();
      dropdown.disableEditing();
      dropdown.select('NO');
      expect(dropdown.isEditable()).toBe(false);
    });

    it('still stores custom text as is and makes the dropdown editable', async () => {
      const { dropdown } = await createFields();
      dropdown.disableEditing();
      dropdown.select('Atlantis');
      expect(dropdown.isEditable()).toBe(true);
      expect(storedValue(dropdown)).toBe('Atlantis');
    });

    it('still rejects unknown options in an option list', async () => {
      const { optionList } = await createFields();
      expect(() => optionList.select('Atlantis')).toThrow();
    });

    it('stores export values and indices for multiple selections', async () => {
      const { optionList } = await createFields();
      optionList.select(['Norway', 'DK']);
      expect(storedValue(optionList)).toEqual(['NO', 'DK']);
      expect(storedIndices(optionList)).toEqual([0, 2]);
    });

    it('stores the indices in ascending order', async () => {
      const { optionList } = await createFields(
        Array.from({ length: 12 }, (_, i) => [`${i}`, `Option ${i}`]),
      );
      optionList.select(['Option 10', 'Option 2']);
      expect(storedValue(optionList)).toEqual(['10', '2']);
      expect(storedIndices(optionList)).toEqual([2, 10]);
    });

    it('merges with a value that another program stored', async () => {
      const { optionList } = await createFields();
      optionList.acroField.dict.set(PDFName.of('V'), PDFString.of('SE'));
      optionList.select('Norway', true);
      expect(storedValue(optionList)).toEqual(['SE', 'NO']);
      expect(storedIndices(optionList)).toEqual([0, 1]);
    });

    it('rewrites a legacy display value to its export value when merging', async () => {
      const { optionList } = await createFields();
      optionList.acroField.dict.set(PDFName.of('V'), PDFString.of('Sweden'));
      optionList.select('Norway', true);
      expect(storedValue(optionList)).toEqual(['SE', 'NO']);
      expect(storedIndices(optionList)).toEqual([0, 1]);
    });

    it('does not store the same option twice when given its display text and export value', async () => {
      const { optionList } = await createFields();
      optionList.select(['Norway', 'NO']);
      expect(storedValue(optionList)).toBe('NO');
      expect(optionList.getSelected()).toEqual(['NO']);
    });

    it('prefers the display text when a string is both', async () => {
      const { dropdown } = await createFields([
        ['1', '2'],
        ['2', '1'],
      ]);
      dropdown.select('1');
      expect(storedValue(dropdown)).toBe('2');
    });

    it('reads a stored /V as an export value when it is also a display text', async () => {
      const { dropdown, font } = await createFields([
        ['SE', 'Sweden'],
        ['NO', 'SE'],
      ]);
      dropdown.acroField.dict.set(PDFName.of('V'), PDFString.of('SE'));
      dropdown.updateAppearances(font);
      expect(drawnOperators(dropdown)).toContain(
        font.encodeText('Sweden').toString(),
      );
    });

    it('records which option was selected when export values repeat', async () => {
      const { dropdown, optionList, font } = await createFields([
        ['X', 'First'],
        ['X', 'Second'],
      ]);
      dropdown.select('Second');
      optionList.select('Second');
      expect(storedValue(dropdown)).toBe('X');
      expect(storedIndices(dropdown)).toEqual([1]);
      expect(storedIndices(optionList)).toEqual([1]);

      dropdown.updateAppearances(font);
      expect(drawnOperators(dropdown)).toContain(
        font.encodeText('Second').toString(),
      );
    });

    it('drops the recorded index when another option is selected', async () => {
      const { dropdown } = await createFields([
        ['X', 'First'],
        ['X', 'Second'],
        ['Y', 'Third'],
      ]);
      dropdown.select('Second');
      dropdown.select('Third');
      expect(storedValue(dropdown)).toBe('Y');
      expect(storedIndices(dropdown)).toBeUndefined();
    });
  });

  describe('drawing', () => {
    // `Norway` is what older versions stored, `NO` is what PDF readers store
    it.each(['NO', 'Norway'])(
      'draws the display text for %s',
      async (value) => {
        const { dropdown, font } = await createFields();
        dropdown.acroField.dict.set(PDFName.of('V'), PDFString.of(value));
        dropdown.updateAppearances(font);
        expect(drawnOperators(dropdown)).toContain(
          font.encodeText('Norway').toString(),
        );
      },
    );

    it('draws custom text as is', async () => {
      const { dropdown, font } = await createFields();
      dropdown.select('Atlantis');
      dropdown.updateAppearances(font);
      expect(drawnOperators(dropdown)).toContain(
        font.encodeText('Atlantis').toString(),
      );
    });

    it.each(['NO', 'Norway'])('highlights the option for %s', async (value) => {
      const { optionList, font } = await createFields();
      optionList.updateAppearances(font);
      expect(countHighlights(optionList)).toBe(0);
      optionList.acroField.dict.set(PDFName.of('V'), PDFString.of(value));
      optionList.updateAppearances(font);
      expect(countHighlights(optionList)).toBe(1);
    });

    it('highlights only the selected option when display texts repeat', async () => {
      const { optionList, font } = await createFields([
        ['A', 'Same'],
        ['B', 'Same'],
      ]);
      optionList.select('B');
      optionList.updateAppearances(font);
      expect(countHighlights(optionList)).toBe(1);
    });
  });

  it('keeps the selection after saving and loading', async () => {
    const { pdfDoc, dropdown, optionList } = await createFields();
    dropdown.select('Sweden');
    optionList.select(['Norway', 'Denmark']);
    const loaded = await PDFDocument.load(await pdfDoc.save());
    const form = loaded.getForm();
    expect(storedValue(form.getDropdown('dropdown'))).toBe('SE');
    expect(storedValue(form.getOptionList('optionList'))).toEqual(['NO', 'DK']);
  });
});
