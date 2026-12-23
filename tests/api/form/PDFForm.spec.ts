import fs from 'fs';
import {
  PDFDocument,
  PDFTextField,
  PDFCheckBox,
  PDFButton,
  PDFRadioGroup,
  PDFOptionList,
  PDFDropdown,
  PDFWidgetAnnotation,
  PDFDict,
  PDFName,
  PDFNull,
  PDFForm,
  PDFAcroForm,
  PDFRef,
} from '../../../src/index';

const getPageXObjectRefs = (page: ReturnType<PDFDocument['getPage']>) => {
  const xObjects = page.node
    .Resources()
    ?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  return xObjects ? xObjects.values() : [];
};

const getWidgets = (pdfDoc: PDFDocument) =>
  pdfDoc.context
    .enumerateIndirectObjects()
    .map(([, obj]) => obj)
    .filter(
      (obj) =>
        obj instanceof PDFDict &&
        obj.get(PDFName.of('Type')) === PDFName.of('Annot') &&
        obj.get(PDFName.of('Subtype')) === PDFName.of('Widget'),
    )
    .map((obj) => obj as PDFDict);

const getRefs = (pdfDoc: PDFDocument) =>
  pdfDoc.context.enumerateIndirectObjects().map(([ref]) => ref as PDFRef);

const getApRefs = (widget: PDFWidgetAnnotation) => {
  const onValue = widget.getOnValue() ?? PDFName.of('Yes');
  const aps = widget.getAppearances();
  return [
    (aps?.normal as PDFDict).get(onValue),
    (aps?.rollover as PDFDict | undefined)?.get(onValue),
    (aps?.down as PDFDict | undefined)?.get(onValue),
    (aps?.normal as PDFDict).get(PDFName.of('Off')),
    (aps?.rollover as PDFDict | undefined)?.get(PDFName.of('Off')),
    (aps?.down as PDFDict | undefined)?.get(PDFName.of('Off')),
  ].filter(Boolean);
};

const flatten = <T>(arr: T[][]): T[] =>
  arr.reduce((curr, acc) => [...acc, ...curr], []);

const fancyFieldsPdfBytes = fs.readFileSync('assets/pdfs/fancy_fields.pdf');
// const sampleFormPdfBytes = fs.readFileSync('assets/pdfs/sample_form.pdf');
// const combedPdfBytes = fs.readFileSync('assets/pdfs/with_combed_fields.pdf');
// const dodPdfBytes = fs.readFileSync('assets/pdfs/dod_character.pdf');
const xfaPdfBytes = fs.readFileSync('assets/pdfs/with_xfa_fields.pdf');
const signaturePdfBytes = fs.readFileSync('assets/pdfs/with_signature.pdf');

describe('PDFForm', () => {
  const origConsoleWarn = console.warn;

  beforeAll(() => {
    const ignoredWarnings = [
      'Removing XFA form data as pdf-lib does not support reading or writing XFA',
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

  // prettier-ignore
  it('provides access to all terminal fields in an AcroForm', async () => {
    const pdfDoc = await PDFDocument.load(fancyFieldsPdfBytes);
    const form = pdfDoc.getForm();
    const fields = form.getFields();

    expect(fields.length).toBe(15);

    expect(form.getField('Prefix ⚽️')).toBeInstanceOf(PDFTextField);
    expect(form.getField('First Name 🚀')).toBeInstanceOf(PDFTextField);
    expect(form.getField('MiddleInitial 🎳')).toBeInstanceOf(PDFTextField);
    expect(form.getField('LastName 🛩')).toBeInstanceOf(PDFTextField);
    expect(form.getField('Are You A Fairy? 🌿')).toBeInstanceOf(PDFCheckBox);
    expect(form.getField('Is Your Power Level Over 9000? 💪')).toBeInstanceOf(PDFCheckBox);
    expect(form.getField('Can You Defeat Enemies In One Punch? 👊')).toBeInstanceOf(PDFCheckBox);
    expect(form.getField('Will You Ever Let Me Down? ☕️')).toBeInstanceOf(PDFCheckBox);
    expect(form.getField('Eject 📼')).toBeInstanceOf(PDFButton);
    expect(form.getField('Submit 📝')).toBeInstanceOf(PDFButton);
    expect(form.getField('Play ▶️')).toBeInstanceOf(PDFButton);
    expect(form.getField('Launch 🚀')).toBeInstanceOf(PDFButton);
    expect(form.getField('Historical Figures 🐺')).toBeInstanceOf(PDFRadioGroup);
    expect(form.getField('Which Are Planets? 🌎')).toBeInstanceOf(PDFOptionList);
    expect(form.getField('Choose A Gundam 🤖')).toBeInstanceOf(PDFDropdown);

    const fieldDicts = fields.map(f => f.acroField.dict);
    const getFieldDict = (name: string) => form.getField(name)?.acroField.dict;

    expect(fieldDicts).toContain(getFieldDict('Prefix ⚽️'));
    expect(fieldDicts).toContain(getFieldDict('First Name 🚀'));
    expect(fieldDicts).toContain(getFieldDict('MiddleInitial 🎳'));
    expect(fieldDicts).toContain(getFieldDict('LastName 🛩'));
    expect(fieldDicts).toContain(getFieldDict('Are You A Fairy? 🌿'));
    expect(fieldDicts).toContain(getFieldDict('Is Your Power Level Over 9000? 💪'));
    expect(fieldDicts).toContain(getFieldDict('Can You Defeat Enemies In One Punch? 👊'));
    expect(fieldDicts).toContain(getFieldDict('Will You Ever Let Me Down? ☕️'));
    expect(fieldDicts).toContain(getFieldDict('Eject 📼'));
    expect(fieldDicts).toContain(getFieldDict('Submit 📝'));
    expect(fieldDicts).toContain(getFieldDict('Play ▶️'));
    expect(fieldDicts).toContain(getFieldDict('Launch 🚀'));
    expect(fieldDicts).toContain(getFieldDict('Historical Figures 🐺'));
    expect(fieldDicts).toContain(getFieldDict('Which Are Planets? 🌎'));
    expect(fieldDicts).toContain(getFieldDict('Choose A Gundam 🤖'));
  });

  // Need to also run this test with assets/pdfs/with_xfa_fields.pdf as it has "partial/50%" APs for checkboxes (is only missing the /Off APs)
  it('does not override existing appearance streams for check boxes and radio groups if they already exist', async () => {
    const pdfDoc = await PDFDocument.load(fancyFieldsPdfBytes);
    const form = pdfDoc.getForm();

    // Get fields
    const cb1 = form.getCheckBox('Are You A Fairy? 🌿');
    const cb2 = form.getCheckBox('Is Your Power Level Over 9000? 💪');
    const cb3 = form.getCheckBox('Can You Defeat Enemies In One Punch? 👊');
    const cb4 = form.getCheckBox('Will You Ever Let Me Down? ☕️');
    const rg1 = form.getRadioGroup('Historical Figures 🐺');

    // Assert preconditions
    expect(cb1.isChecked()).toBe(true);
    expect(cb2.isChecked()).toBe(false);
    expect(cb3.isChecked()).toBe(true);
    expect(cb4.isChecked()).toBe(false);
    expect(rg1.getSelected()).toEqual('Marcus Aurelius 🏛️');

    // Collect all existing appearance streams
    const fields = [cb1, cb2, cb3, cb4, rg1];
    const widgets = flatten(fields.map((f) => f.acroField.getWidgets()));
    const originalAps = flatten(widgets.map(getApRefs));

    // (1) Run appearance update
    form.updateFieldAppearances();

    // (1) Make sure no new appearance streams were created
    expect(flatten(widgets.map(getApRefs))).toEqual(originalAps);

    // (2) Flip check box values
    cb1.uncheck();
    cb2.check();
    cb3.uncheck();
    cb4.check();

    // (2) un appearance update
    form.updateFieldAppearances();

    // (2) Make sure no new appearance streams were created
    expect(flatten(widgets.map(getApRefs))).toEqual(originalAps);

    // (3) Change radio group value
    rg1.select('Alexander Hamilton 🇺🇸');

    // (3) Run appearance update
    form.updateFieldAppearances();

    // (3) Make sure no new appearance streams were created
    expect(flatten(widgets.map(getApRefs))).toEqual(originalAps);
  });

  it('creates appearance streams for widgets that do not have any', async () => {
    const pdfDoc = await PDFDocument.create();

    const page = pdfDoc.addPage();

    const form = pdfDoc.getForm();

    const btn = form.createButton('a.button.field');
    const cb = form.createCheckBox('a.checkbox.field');
    const dd = form.createDropdown('a.dropdown.field');
    const ol = form.createOptionList('a.optionlist.field');
    const tf = form.createTextField('a.text.field');

    // Skipping Radio Groups for this test as they _must_ have APs or else the
    // value represented by each radio button is undefined.
    //   const rg = form.createRadioGroup('a.radiogroup.field');

    btn.addToPage('foo', page);
    cb.addToPage(page);
    dd.addToPage(page);
    ol.addToPage(page);
    tf.addToPage(page);
    // rg.addOptionToPage('bar', page);

    const widgets = getWidgets(pdfDoc);

    expect(widgets.length).toBe(5);

    const aps = () => widgets.filter((w) => w.has(PDFName.of('AP'))).length;

    expect(aps()).toBe(5);

    widgets.forEach((w) => w.delete(PDFName.of('AP')));

    expect(aps()).toBe(0);

    form.updateFieldAppearances();

    expect(aps()).toBe(5);
  });

  it('removes XFA entries when it is accessed', async () => {
    const pdfDoc = await PDFDocument.load(xfaPdfBytes);
    const acroForm = pdfDoc.catalog.getOrCreateAcroForm();
    expect(acroForm.dict.has(PDFName.of('XFA'))).toBe(true);
    expect(pdfDoc.getForm()).toBeInstanceOf(PDFForm);
    expect(acroForm.dict.has(PDFName.of('XFA'))).toBe(false);
  });

  it('is only created if it is accessed', async () => {
    const pdfDoc = await PDFDocument.create();
    expect(pdfDoc.catalog.getAcroForm()).toBe(undefined);
    expect(pdfDoc.getForm()).toBeInstanceOf(PDFForm);
    expect(pdfDoc.catalog.getAcroForm()).toBeInstanceOf(PDFAcroForm);
  });

  it('does not update appearance streams if "updateFieldAppearances" is true, but no fields are dirty', async () => {
    const pdfDoc = await PDFDocument.load(fancyFieldsPdfBytes);

    const widgets = getWidgets(pdfDoc);
    expect(widgets.length).toBe(24);

    const aps = () => widgets.filter((w) => w.has(PDFName.of('AP'))).length;
    expect(aps()).toBe(24);

    widgets.forEach((w) => w.delete(PDFName.of('AP')));
    expect(aps()).toBe(0);

    await pdfDoc.save({ updateFieldAppearances: true });
    expect(aps()).toBe(0);
  });

  it('does not update appearance streams if "updateFieldAppearances" is false, even if fields are dirty', async () => {
    const pdfDoc = await PDFDocument.load(fancyFieldsPdfBytes);

    const widgets = getWidgets(pdfDoc);
    expect(widgets.length).toBe(24);

    const aps = () => widgets.filter((w) => w.has(PDFName.of('AP'))).length;
    expect(aps()).toBe(24);

    widgets.forEach((w) => w.delete(PDFName.of('AP')));
    expect(aps()).toBe(0);

    const form = pdfDoc.getForm();
    form.getFields().forEach((f) => form.markFieldAsDirty(f.ref));

    await pdfDoc.save({ updateFieldAppearances: false });
    expect(aps()).toBe(0);
  });

  it('does update appearance streams if "updateFieldAppearances" is true, and fields are dirty', async () => {
    const pdfDoc = await PDFDocument.load(fancyFieldsPdfBytes);

    const widgets = getWidgets(pdfDoc);
    expect(widgets.length).toBe(24);

    const aps = () => widgets.filter((w) => w.has(PDFName.of('AP'))).length;
    expect(aps()).toBe(24);

    widgets.forEach((w) => w.delete(PDFName.of('AP')));
    expect(aps()).toBe(0);

    const form = pdfDoc.getForm();
    form.getFields().forEach((f) => form.markFieldAsDirty(f.ref));

    await pdfDoc.save({ updateFieldAppearances: true });
    expect(aps()).toBe(20);
  });

  it('does not throw errors for PDFSignature fields', async () => {
    const pdfDoc = await PDFDocument.load(signaturePdfBytes);

    const widgets = getWidgets(pdfDoc);
    expect(widgets.length).toBe(1);

    const form = pdfDoc.getForm();

    expect(() => form.updateFieldAppearances()).not.toThrow();

    expect(
      pdfDoc.save({ updateFieldAppearances: true }),
    ).resolves.toBeInstanceOf(Uint8Array);
  });

  it('it cleans references of removed fields and their widgets', async () => {
    const pdfDoc = await PDFDocument.load(fancyFieldsPdfBytes);
    const form = pdfDoc.getForm();

    const refs1 = getRefs(pdfDoc);

    const cb = form.getCheckBox('Will You Ever Let Me Down? ☕️');
    const rg = form.getRadioGroup('Historical Figures 🐺');

    const cbWidgetRefs = cb.acroField.normalizedEntries().Kids.asArray();
    const rgWidgetRefs = cb.acroField.normalizedEntries().Kids.asArray();

    expect(cbWidgetRefs.length).toBeGreaterThan(0);
    expect(rgWidgetRefs.length).toBeGreaterThan(0);

    // Assert that refs are present before their fields have been removed
    expect(refs1.includes(cb.ref)).toBe(true);
    expect(refs1.includes(rg.ref)).toBe(true);
    cbWidgetRefs.forEach((ref) => expect(refs1).toContain(ref));
    rgWidgetRefs.forEach((ref) => expect(refs1).toContain(ref));

    form.removeField(cb);
    form.removeField(rg);

    const refs2 = getRefs(pdfDoc);

    // Assert that refs are not present after their fields have been removed
    expect(refs2.includes(cb.ref)).toBe(false);
    expect(refs2.includes(rg.ref)).toBe(false);
    cbWidgetRefs.forEach((ref) => expect(refs2).not.toContain(ref));
    rgWidgetRefs.forEach((ref) => expect(refs2).not.toContain(ref));
  });

  it('it cleans references of removed fields and their widgets when created with pdf-lib', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const form = pdfDoc.getForm();

    const cb = form.createCheckBox('a.new.check.box');
    const tf = form.createTextField('a.new.text.field');

    cb.addToPage(page);
    tf.addToPage(page);

    const refs1 = getRefs(pdfDoc);

    const cbWidgetRefs = cb.acroField.normalizedEntries().Kids.asArray();
    const tfWidgetRefs = cb.acroField.normalizedEntries().Kids.asArray();

    expect(cbWidgetRefs.length).toBeGreaterThan(0);
    expect(tfWidgetRefs.length).toBeGreaterThan(0);

    // Assert that refs are present before their fields have been removed
    expect(refs1.includes(cb.ref)).toBe(true);
    expect(refs1.includes(tf.ref)).toBe(true);
    cbWidgetRefs.forEach((ref) => expect(refs1).toContain(ref));
    tfWidgetRefs.forEach((ref) => expect(refs1).toContain(ref));

    form.removeField(cb);
    form.removeField(tf);

    const refs2 = getRefs(pdfDoc);

    // Assert that refs are not present after their fields have been removed
    expect(refs2.includes(cb.ref)).toBe(false);
    expect(refs2.includes(tf.ref)).toBe(false);
    cbWidgetRefs.forEach((ref) => expect(refs2).not.toContain(ref));
    tfWidgetRefs.forEach((ref) => expect(refs2).not.toContain(ref));
  });

  it('flattens orphaned widget annotations not registered in AcroForm.Fields', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const form = pdfDoc.getForm();
    const { context } = pdfDoc;

    const textApRef = context.register(
      context.formXObject([], { BBox: context.obj([0, 0, 100, 20]) }),
    );
    const textWidgetRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        FT: 'Tx',
        T: 'OrphanText',
        V: 'hello',
        Rect: [50, 700, 150, 720],
        AP: { N: textApRef },
      }),
    );
    page.node.addAnnot(textWidgetRef);

    const onApRef = context.register(
      context.formXObject([], { BBox: context.obj([0, 0, 20, 20]) }),
    );
    const offApRef = context.register(
      context.formXObject([], { BBox: context.obj([0, 0, 20, 20]) }),
    );
    const checkWidgetRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        FT: 'Btn',
        T: 'OrphanCheck',
        V: 'Yes',
        AS: 'Yes',
        Rect: [50, 650, 70, 670],
        AP: { N: { Yes: onApRef, Off: offApRef } },
      }),
    );
    page.node.addAnnot(checkWidgetRef);

    expect(form.getFields()).toHaveLength(0);
    expect(page.node.Annots()!.size()).toBe(2);

    form.flatten();

    expect(page.node.Annots()?.size() ?? 0).toBe(0);
    expect(context.lookup(textWidgetRef)).toBe(undefined);
    expect(context.lookup(checkWidgetRef)).toBe(undefined);
    // Appearance streams stay alive via page XObject resources
    expect(context.lookup(textApRef)).toBeTruthy();
    expect(context.lookup(onApRef)).toBeTruthy();
  });

  it('leaves orphaned widgets without appearances untouched', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const form = pdfDoc.getForm();
    const { context } = pdfDoc;

    const widgetRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        FT: 'Tx',
        T: 'NoAppearance',
        Rect: [50, 700, 150, 720],
      }),
    );
    page.node.addAnnot(widgetRef);

    const origConsoleError = console.error;
    console.error = jest.fn();
    try {
      form.flatten();
    } finally {
      console.error = origConsoleError;
    }

    expect(page.node.Annots()!.size()).toBe(1);
    expect(page.node.Annots()!.get(0)).toBe(widgetRef);
    // Must not invent an empty /AP on failure
    expect(context.lookup(widgetRef, PDFDict).has(PDFName.of('AP'))).toBe(
      false,
    );
  });

  it('still flattens registered fields and does not leave their widgets behind', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const form = pdfDoc.getForm();

    const tf = form.createTextField('registered.text');
    tf.setText('hi');
    tf.addToPage(page);

    expect(form.getFields()).toHaveLength(1);
    expect(page.node.Annots()!.size()).toBe(1);

    form.flatten();

    expect(form.getFields()).toHaveLength(0);
    expect(page.node.Annots()?.size() ?? 0).toBe(0);
  });

  it('skips terminal fields that have no /FT instead of throwing', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const form = pdfDoc.getForm();

    form.createTextField('typed').addToPage(page);

    const untyped = form.createTextField('untyped');
    untyped.addToPage(page);
    untyped.acroField.dict.delete(PDFName.of('FT'));

    expect(form.getFields().map((field) => field.getName())).toEqual(['typed']);
    expect(() => form.updateFieldAppearances()).not.toThrow();
    expect(() => form.flatten()).not.toThrow();
    expect(form.getFields()).toHaveLength(0);

    await expect(
      pdfDoc.save({ updateFieldAppearances: true }),
    ).resolves.toBeInstanceOf(Uint8Array);
  });

  it('flattens orphaned widgets whose /FT is inherited from /Parent', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const form = pdfDoc.getForm();

    const tf = form.createTextField('orphan.text');
    tf.setText('hello');
    tf.addToPage(page, { x: 50, y: 700, width: 150, height: 20 });

    const savedBytes = await pdfDoc.save();
    const reloaded = await PDFDocument.load(savedBytes);
    const reloadedPage = reloaded.getPage(0);
    const { context } = reloaded;

    // Verify pdf-lib emits /FT on /Parent rather than on the widget dict
    const initialWidgetRef = reloadedPage.node.Annots()!.get(0) as PDFRef;
    const initialWidgetDict = context.lookup(initialWidgetRef, PDFDict);
    expect(initialWidgetDict.has(PDFName.of('FT'))).toBe(false);
    expect(
      initialWidgetDict
        .lookup(PDFName.of('Parent'), PDFDict)
        .lookup(PDFName.of('FT')),
    ).toBe(PDFName.of('Tx'));
    const inheritedApRef = initialWidgetDict
      .lookup(PDFName.of('AP'), PDFDict)
      .get(PDFName.of('N')) as PDFRef;

    // Clear AcroForm.Fields so the widget becomes an orphan with inherited /FT
    reloaded.catalog
      .getAcroForm()!
      .dict.set(PDFName.of('Fields'), context.obj([]));

    // Also add a merged direct-/FT orphan widget on the same page
    const mergedApRef = context.register(
      context.formXObject([], { BBox: context.obj([0, 0, 100, 20]) }),
    );
    const mergedWidgetRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        FT: 'Tx',
        T: 'MergedOrphan',
        V: 'world',
        Rect: [50, 650, 150, 670],
        AP: { N: mergedApRef },
      }),
    );
    reloadedPage.node.addAnnot(mergedWidgetRef);

    const reloadedForm = reloaded.getForm();
    expect(reloadedForm.getFields()).toHaveLength(0);
    expect(reloadedPage.node.Annots()!.size()).toBe(2);

    reloadedForm.flatten();

    expect(reloadedPage.node.Annots()?.size() ?? 0).toBe(0);
    expect(context.lookup(initialWidgetRef)).toBe(undefined);
    expect(context.lookup(mergedWidgetRef)).toBe(undefined);
    const drawnRefs = getPageXObjectRefs(reloadedPage);
    expect(drawnRefs).toContain(inheritedApRef);
    expect(drawnRefs).toContain(mergedApRef);

    // Flattened state survives save and reload
    const flattenedBytes = await reloaded.save();
    const finalDoc = await PDFDocument.load(flattenedBytes);
    const finalPage = finalDoc.getPage(0);
    expect(finalPage.node.Annots()?.size() ?? 0).toBe(0);
    expect(getPageXObjectRefs(finalPage)).toHaveLength(2);
  });

  it('flattens orphaned widgets inheriting /FT across multiple /Parent levels', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const form = pdfDoc.getForm();
    const { context } = pdfDoc;

    const grandParentRef = context.register(
      context.obj({ FT: 'Tx', T: 'GrandParent' }),
    );
    const parentRef = context.register(
      context.obj({ T: 'Parent', Parent: grandParentRef }),
    );
    const apRef = context.register(
      context.formXObject([], { BBox: context.obj([0, 0, 100, 20]) }),
    );
    const widgetRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: parentRef,
        Rect: [50, 700, 150, 720],
        AP: { N: apRef },
      }),
    );
    page.node.addAnnot(widgetRef);

    form.flatten();

    expect(page.node.Annots()?.size() ?? 0).toBe(0);
    expect(context.lookup(widgetRef)).toBe(undefined);
    expect(getPageXObjectRefs(page)).toContain(apRef);
  });

  it('flattens multiple orphaned widgets sharing a /Parent across pages and preserves /Parent on partial failure', async () => {
    const pdfDoc = await PDFDocument.create();
    const page1 = pdfDoc.addPage();
    const page2 = pdfDoc.addPage();
    const form = pdfDoc.getForm();
    const { context } = pdfDoc;

    // Shared parent whose kids all have /AP across two pages
    const sharedParentRef = context.register(
      context.obj({ FT: 'Tx', T: 'SharedMultiPage' }),
    );
    const ap1 = context.register(
      context.formXObject([], { BBox: context.obj([0, 0, 100, 20]) }),
    );
    const ap2 = context.register(
      context.formXObject([], { BBox: context.obj([0, 0, 100, 20]) }),
    );
    const ap3 = context.register(
      context.formXObject([], { BBox: context.obj([0, 0, 100, 20]) }),
    );
    const w1Ref = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: sharedParentRef,
        Rect: [10, 700, 110, 720],
        AP: { N: ap1 },
      }),
    );
    const w2Ref = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: sharedParentRef,
        Rect: [10, 660, 110, 680],
        AP: { N: ap2 },
      }),
    );
    const w3Ref = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: sharedParentRef,
        Rect: [10, 700, 110, 720],
        AP: { N: ap3 },
      }),
    );
    page1.node.addAnnot(w1Ref);
    page1.node.addAnnot(w2Ref);
    page2.node.addAnnot(w3Ref);

    // Shared parent with partial failure: one sibling has /AP, one lacks /AP
    const partialParentRef = context.register(
      context.obj({ FT: 'Tx', T: 'SharedPartial' }),
    );
    const partialAp = context.register(
      context.formXObject([], { BBox: context.obj([0, 0, 100, 20]) }),
    );
    const goodKidRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: partialParentRef,
        Rect: [10, 620, 110, 640],
        AP: { N: partialAp },
      }),
    );
    const missingApKidRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: partialParentRef,
        Rect: [10, 580, 110, 600],
      }),
    );
    page1.node.addAnnot(goodKidRef);
    page1.node.addAnnot(missingApKidRef);

    const origConsoleError = console.error;
    console.error = jest.fn();
    try {
      form.flatten();
    } finally {
      console.error = origConsoleError;
    }

    // All three widgets of sharedParentRef flattened across both pages
    expect(context.lookup(w1Ref)).toBe(undefined);
    expect(context.lookup(w2Ref)).toBe(undefined);
    expect(context.lookup(w3Ref)).toBe(undefined);
    expect(page2.node.Annots()?.size() ?? 0).toBe(0);
    expect(getPageXObjectRefs(page2)).toEqual([ap3]);

    // Good sibling flattened; sibling without /AP stays untouched with /Parent intact
    expect(context.lookup(goodKidRef)).toBe(undefined);
    expect(page1.node.Annots()!.size()).toBe(1);
    expect(page1.node.Annots()!.get(0)).toBe(missingApKidRef);
    expect(context.lookup(missingApKidRef, PDFDict).has(PDFName.of('AP'))).toBe(
      false,
    );
    expect(
      context.lookup(partialParentRef, PDFDict).lookup(PDFName.of('FT')),
    ).toBe(PDFName.of('Tx'));
    expect(getPageXObjectRefs(page1)).toEqual(
      expect.arrayContaining([ap1, ap2, partialAp]),
    );
    expect(getPageXObjectRefs(page1)).toHaveLength(3);
  });

  it('resolves inherited /V for orphaned check box and radio group widgets while preserving /AS precedence', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const form = pdfDoc.getForm();
    const { context } = pdfDoc;

    const makeAp = () =>
      context.register(
        context.formXObject([], { BBox: context.obj([0, 0, 20, 20]) }),
      );

    // 1. Orphan CheckBox inheriting /FT /Btn and /V /Yes from /Parent (no /AS)
    const cbOnAp = makeAp();
    const cbOffAp = makeAp();
    const cbParentRef = context.register(
      context.obj({ FT: 'Btn', T: 'OrphanCB', V: 'Yes' }),
    );
    const cbWidgetRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: cbParentRef,
        Rect: [50, 700, 70, 720],
        AP: { N: { Yes: cbOnAp, Off: cbOffAp } },
      }),
    );
    page.node.addAnnot(cbWidgetRef);

    // 2. Orphan RadioGroup sharing /Parent with /FT /Btn and /V /ChoiceA
    const radioParentRef = context.register(
      context.obj({ FT: 'Btn', T: 'OrphanRadio', V: 'ChoiceA' }),
    );
    // 2a. Selected option with no /AS -> inherits /V /ChoiceA
    const radioAOn = makeAp();
    const radioAOff = makeAp();
    const radioARef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: radioParentRef,
        Rect: [50, 660, 70, 680],
        AP: { N: { ChoiceA: radioAOn, Off: radioAOff } },
      }),
    );
    page.node.addAnnot(radioARef);

    // 2b. Unselected option with explicit /AS /Off -> /AS MUST win over parent /V
    const radioBOn = makeAp();
    const radioBOff = makeAp();
    const radioBRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: radioParentRef,
        AS: 'Off',
        Rect: [80, 660, 100, 680],
        AP: { N: { ChoiceA: radioBOn, Off: radioBOff } },
      }),
    );
    page.node.addAnnot(radioBRef);

    // 2c. Non-matching option with no /AS -> inherits /V /ChoiceA, falls back to /Off
    const radioCOn = makeAp();
    const radioCOff = makeAp();
    const radioCRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: radioParentRef,
        Rect: [110, 660, 130, 680],
        AP: { N: { ChoiceB: radioCOn, Off: radioCOff } },
      }),
    );
    page.node.addAnnot(radioCRef);

    form.flatten();

    expect(page.node.Annots()?.size() ?? 0).toBe(0);
    const drawnRefs = getPageXObjectRefs(page);
    expect(drawnRefs).toEqual(
      expect.arrayContaining([cbOnAp, radioAOn, radioBOff, radioCOff]),
    );
    expect(drawnRefs).toHaveLength(4);
    expect(drawnRefs).not.toContain(cbOffAp);
    expect(drawnRefs).not.toContain(radioAOff);
    expect(drawnRefs).not.toContain(radioBOn);
    expect(drawnRefs).not.toContain(radioCOn);

    // 3. Real pdf-lib created CheckBox and RadioGroup orphaned by clearing AcroForm.Fields
    const doc2 = await PDFDocument.create();
    const page2 = doc2.addPage();
    const form2 = doc2.getForm();
    const cb = form2.createCheckBox('orphan.cb');
    cb.addToPage(page2, { x: 50, y: 700, width: 20, height: 20 });
    cb.check();
    const rg = form2.createRadioGroup('orphan.rg');
    rg.addOptionToPage('opt1', page2, { x: 50, y: 650, width: 20, height: 20 });
    rg.addOptionToPage('opt2', page2, { x: 80, y: 650, width: 20, height: 20 });
    rg.select('opt1');

    const reloaded2 = await PDFDocument.load(await doc2.save());
    const reloadedPage2 = reloaded2.getPage(0);
    // Remove /AS from the check box widget so it must inherit /V from /Parent
    const cbReloadedDict = reloaded2.context.lookup(
      reloadedPage2.node.Annots()!.get(0) as PDFRef,
      PDFDict,
    );
    cbReloadedDict.delete(PDFName.of('AS'));
    const cbExpectedOnRef = cbReloadedDict
      .lookup(PDFName.of('AP'), PDFDict)
      .lookup(PDFName.of('N'), PDFDict)
      .get(PDFName.of('Yes')) as PDFRef;

    reloaded2.catalog
      .getAcroForm()!
      .dict.set(PDFName.of('Fields'), reloaded2.context.obj([]));

    reloaded2.getForm().flatten();

    expect(reloadedPage2.node.Annots()?.size() ?? 0).toBe(0);
    const drawnRefs2 = getPageXObjectRefs(reloadedPage2);
    expect(drawnRefs2).toHaveLength(3);
    expect(drawnRefs2).toContain(cbExpectedOnRef);
  });

  it('does not treat widgets reachable from AcroForm.Fields as orphans', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const form = pdfDoc.getForm();
    const { context } = pdfDoc;

    const makeAp = () =>
      context.register(
        context.formXObject([], { BBox: context.obj([0, 0, 100, 20]) }),
      );

    // Registered field with unknown /FT /Custom (skipped by getFields()) + child widget
    const customKidAp = makeAp();
    const customParentRef = context.register(
      context.obj({ FT: 'Custom', T: 'CustomField', Kids: [] }),
    );
    const customKidRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: customParentRef,
        Rect: [50, 700, 150, 720],
        AP: { N: customKidAp },
      }),
    );
    context
      .lookup(customParentRef, PDFDict)
      .set(PDFName.of('Kids'), context.obj([customKidRef]));
    form.acroForm.addField(customParentRef);
    page.node.addAnnot(customKidRef);

    // Registered field with unknown /FT /Custom whose kid only links via /Parent
    // (not listed in /Kids), exercising ancestor walk in reachability check
    const customParentOnlyAp = makeAp();
    const customParentOnlyRef = context.register(
      context.obj({ FT: 'Custom', T: 'CustomParentOnly' }),
    );
    const customParentOnlyKidRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: customParentOnlyRef,
        Rect: [50, 680, 150, 700],
        AP: { N: customParentOnlyAp },
      }),
    );
    form.acroForm.addField(customParentOnlyRef);
    page.node.addAnnot(customParentOnlyKidRef);

    // Registered merged field with unknown /FT /Custom directly in AcroForm.Fields
    const customMergedAp = makeAp();
    const customMergedRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        FT: 'Custom',
        T: 'CustomMerged',
        Rect: [50, 660, 150, 680],
        AP: { N: customMergedAp },
      }),
    );
    form.acroForm.addField(customMergedRef);
    page.node.addAnnot(customMergedRef);

    // Genuine orphan widget on the same page should still flatten
    const orphanAp = makeAp();
    const orphanParentRef = context.register(
      context.obj({ FT: 'Tx', T: 'TrueOrphan' }),
    );
    const orphanWidgetRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: orphanParentRef,
        Rect: [50, 620, 150, 640],
        AP: { N: orphanAp },
      }),
    );
    page.node.addAnnot(orphanWidgetRef);

    expect(form.getFields()).toHaveLength(0);
    expect(page.node.Annots()!.size()).toBe(4);

    form.flatten();

    // Only the genuine orphan is flattened; AcroForm-reachable widgets remain untouched
    expect(context.lookup(orphanWidgetRef)).toBe(undefined);
    expect(page.node.Annots()!.size()).toBe(3);
    expect(page.node.Annots()!.asArray()).toEqual([
      customKidRef,
      customParentOnlyKidRef,
      customMergedRef,
    ]);
    expect(getPageXObjectRefs(page)).toEqual([orphanAp]);
  });

  it('leaves non-widget annotations and widgets without /FT or with dangling /Parent untouched', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const form = pdfDoc.getForm();
    const { context } = pdfDoc;

    const makeAp = () =>
      context.register(
        context.formXObject([], { BBox: context.obj([0, 0, 100, 20]) }),
      );

    // Non-widget annotation
    const linkAnnotRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Link',
        FT: 'Tx',
        Rect: [50, 740, 150, 760],
        AP: { N: makeAp() },
      }),
    );
    // Widget with no /FT and no /Parent
    const noFtWidgetRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Rect: [50, 700, 150, 720],
        AP: { N: makeAp() },
      }),
    );
    // Widget with dangling /Parent reference
    const danglingParentWidgetRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: PDFRef.of(99999),
        Rect: [50, 660, 150, 680],
        AP: { N: makeAp() },
      }),
    );
    // Widget whose /Parent exists but also has no /FT
    const untypedParentRef = context.register(context.obj({ T: 'NoFT' }));
    const untypedParentWidgetRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: untypedParentRef,
        Rect: [50, 620, 150, 640],
        AP: { N: makeAp() },
      }),
    );

    const allRefs = [
      linkAnnotRef,
      noFtWidgetRef,
      danglingParentWidgetRef,
      untypedParentWidgetRef,
    ];
    allRefs.forEach((ref) => page.node.addAnnot(ref));

    form.flatten();

    expect(page.node.Annots()!.asArray()).toEqual(allRefs);
    expect(getPageXObjectRefs(page)).toHaveLength(0);
  });

  it('resolves /FT through /FT null, indirect /FT refs, and inline /Parent dicts', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const form = pdfDoc.getForm();
    const { context } = pdfDoc;

    const makeAp = () =>
      context.register(
        context.formXObject([], { BBox: context.obj([0, 0, 100, 20]) }),
      );

    // 1. /FT null on widget falls through to /Parent /FT
    const ap1 = makeAp();
    const parent1Ref = context.register(context.obj({ FT: 'Tx', T: 'P1' }));
    const w1Ref = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        FT: PDFNull,
        Parent: parent1Ref,
        Rect: [50, 700, 150, 720],
        AP: { N: ap1 },
      }),
    );
    page.node.addAnnot(w1Ref);

    // 2. Indirect PDFRef to /FT on /Parent
    const ap2 = makeAp();
    const indirectFtRef = context.register(PDFName.of('Tx'));
    const parent2Ref = context.register(
      context.obj({ FT: indirectFtRef, T: 'P2' }),
    );
    const w2Ref = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: parent2Ref,
        Rect: [50, 660, 150, 680],
        AP: { N: ap2 },
      }),
    );
    page.node.addAnnot(w2Ref);

    // 3. Inline direct /Parent dict
    const ap3 = makeAp();
    const w3Ref = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: context.obj({ FT: 'Tx', T: 'InlineParent' }),
        Rect: [50, 620, 150, 640],
        AP: { N: ap3 },
      }),
    );
    page.node.addAnnot(w3Ref);

    // 4. /V null on widget falls through to indirect /V on /Parent
    const cbOnAp = makeAp();
    const cbOffAp = makeAp();
    const indirectVRef = context.register(PDFName.of('Yes'));
    const parent4Ref = context.register(
      context.obj({ FT: 'Btn', T: 'P4', V: indirectVRef }),
    );
    const w4Ref = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        V: PDFNull,
        Parent: parent4Ref,
        Rect: [50, 580, 70, 600],
        AP: { N: { Yes: cbOnAp, Off: cbOffAp } },
      }),
    );
    page.node.addAnnot(w4Ref);

    form.flatten();

    expect(page.node.Annots()?.size() ?? 0).toBe(0);
    expect(getPageXObjectRefs(page)).toEqual(
      expect.arrayContaining([ap1, ap2, ap3, cbOnAp]),
    );
    expect(getPageXObjectRefs(page)).toHaveLength(4);
    expect(getPageXObjectRefs(page)).not.toContain(cbOffAp);
  });

  it('handles circular /Parent chains without hanging', async () => {
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage();
    const form = pdfDoc.getForm();
    const { context } = pdfDoc;

    const makeAp = () =>
      context.register(
        context.formXObject([], { BBox: context.obj([0, 0, 100, 20]) }),
      );

    // 1. Self-cycle without /FT
    const selfDict = context.obj({
      Type: 'Annot',
      Subtype: 'Widget',
      Rect: [50, 740, 150, 760],
      AP: { N: makeAp() },
    });
    const selfRef = context.register(selfDict);
    selfDict.set(PDFName.of('Parent'), selfRef);
    page.node.addAnnot(selfRef);

    // 2. 2-hop cycle without /FT: w2 -> p2 -> w2
    const w2Dict = context.obj({
      Type: 'Annot',
      Subtype: 'Widget',
      Rect: [50, 700, 150, 720],
      AP: { N: makeAp() },
    });
    const w2Ref = context.register(w2Dict);
    const p2Ref = context.register(context.obj({ T: 'Cycle2', Parent: w2Ref }));
    w2Dict.set(PDFName.of('Parent'), p2Ref);
    page.node.addAnnot(w2Ref);

    // 3. Cycle with tail without /FT: wTail -> pA -> pB -> pA
    const pADict = context.obj({ T: 'CycleTailA' });
    const pARef = context.register(pADict);
    const pBRef = context.register(
      context.obj({ T: 'CycleTailB', Parent: pARef }),
    );
    pADict.set(PDFName.of('Parent'), pBRef);
    const wTailRef = context.register(
      context.obj({
        Type: 'Annot',
        Subtype: 'Widget',
        Parent: pARef,
        Rect: [50, 680, 150, 700],
        AP: { N: makeAp() },
      }),
    );
    page.node.addAnnot(wTailRef);

    // 4. Cycle WITH /FT on ancestor: w3 -> p3 -> w3 where p3 has /FT /Tx
    const cycleFtAp = makeAp();
    const w3Dict = context.obj({
      Type: 'Annot',
      Subtype: 'Widget',
      Rect: [50, 660, 150, 680],
      AP: { N: cycleFtAp },
    });
    const w3Ref = context.register(w3Dict);
    const p3Ref = context.register(
      context.obj({ FT: 'Tx', T: 'CycleWithFT', Parent: w3Ref }),
    );
    w3Dict.set(PDFName.of('Parent'), p3Ref);
    page.node.addAnnot(w3Ref);

    // 5. Non-empty AcroForm.Fields with a /Kids cycle (without /T on the kid so
    // getAllFields treats the root as terminal) so collectReachableAcroFormDicts
    // and isReachableFromAcroForm are also exercised under cycles
    const cyclicFieldDict = context.obj({ FT: 'Custom', T: 'CyclicAcro' });
    const cyclicFieldRef = context.register(cyclicFieldDict);
    const cyclicKidRef = context.register(
      context.obj({ Kids: [cyclicFieldRef] }),
    );
    cyclicFieldDict.set(PDFName.of('Kids'), context.obj([cyclicKidRef]));
    form.acroForm.addField(cyclicFieldRef);

    form.flatten();

    // Cycles without /FT terminate safely and stay untouched; cycle with /FT flattens
    expect(context.lookup(w3Ref)).toBe(undefined);
    expect(page.node.Annots()!.asArray()).toEqual([selfRef, w2Ref, wTailRef]);
    expect(getPageXObjectRefs(page)).toEqual([cycleFtAp]);
  });

  // TODO: Add method to remove APs and use `NeedsAppearances`? How would this
  //       work with RadioGroups? Just set the APs to `null`but keep the keys?
});
