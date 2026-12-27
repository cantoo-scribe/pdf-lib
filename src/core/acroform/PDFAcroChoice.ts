import PDFAcroTerminal from './PDFAcroTerminal';
import PDFHexString from '../objects/PDFHexString';
import PDFString from '../objects/PDFString';
import PDFArray from '../objects/PDFArray';
import PDFName from '../objects/PDFName';
import PDFNumber from '../objects/PDFNumber';
import { AcroChoiceFlags } from './flags';
import { InvalidAcroFieldValueError, MultiSelectValueError } from '../errors';

interface ChoiceOption {
  value: PDFString | PDFHexString;
  display: PDFString | PDFHexString;
}

/** Find the options with a given export value, or else with that display text */
const findIndicesOfValue = (options: ChoiceOption[], text: string) => {
  const indicesBy = (key: keyof ChoiceOption) =>
    options.flatMap((o, idx) => (o[key].decodeText() === text ? [idx] : []));
  const byValue = indicesBy('value');
  return byValue.length > 0 ? byValue : indicesBy('display');
};

class PDFAcroChoice extends PDFAcroTerminal {
  /**
   * Select options by their display text or their export value. The export
   * values are what is stored in `/V`. Text that matches no option is stored
   * as is.
   */
  selectOptions(texts: string[], merge = false) {
    const options = this.getOptions();
    const values = merge ? this.getValues() : [];
    const indices = merge ? this.getSelectedIndices() : [];

    for (let idx = 0, len = texts.length; idx < len; idx++) {
      const text = texts[idx];
      let index = options.findIndex((o) => o.display.decodeText() === text);
      if (index === -1) {
        index = options.findIndex((o) => o.value.decodeText() === text);
      }
      const value = index === -1 ? text : options[index].value.decodeText();
      values.push(PDFHexString.fromText(value));
      indices.push(index);
    }

    this.setValues(values, indices);
  }

  setValues(values: (PDFString | PDFHexString)[], selectedIndices?: number[]) {
    if (
      this.hasFlag(AcroChoiceFlags.Combo) &&
      !this.hasFlag(AcroChoiceFlags.Edit) &&
      !this.valuesAreValid(values)
    ) {
      throw new InvalidAcroFieldValueError();
    }

    if (values.length === 0) {
      this.dict.delete(PDFName.of('V'));
    }
    if (values.length === 1) {
      this.dict.set(PDFName.of('V'), values[0]);
    }
    if (values.length > 1) {
      if (!this.hasFlag(AcroChoiceFlags.MultiSelect)) {
        throw new MultiSelectValueError();
      }
      this.dict.set(PDFName.of('V'), this.dict.context.obj(values));
    }

    this.updateSelectedIndices(values, selectedIndices);
  }

  valuesAreValid(values: (PDFString | PDFHexString)[]): boolean {
    const options = this.getOptions();
    for (let idx = 0, len = values.length; idx < len; idx++) {
      const val = values[idx].decodeText();
      if (findIndicesOfValue(options, val).length === 0) return false;
    }
    return true;
  }

  updateSelectedIndices(
    values: (PDFString | PDFHexString)[],
    selectedIndices?: number[],
  ) {
    const options = this.getOptions();
    const defaultIndices = values.map(
      (value) => findIndicesOfValue(options, value.decodeText())[0] ?? -1,
    );
    const indices = selectedIndices ?? defaultIndices;

    // A single value only needs `/I` if several options share its export value
    // and the selected one isn't the first of them
    if (values.length > 1 || indices[0] !== defaultIndices[0]) {
      const sorted = [...indices].sort((a, b) => a - b);
      this.dict.set(PDFName.of('I'), this.dict.context.obj(sorted));
    } else {
      this.dict.delete(PDFName.of('I'));
    }
  }

  /**
   * Get the index of the option that each of the [[getValues]] refers to, or
   * `-1` for a value that isn't one of the options. `/I` is only used to tell
   * apart options that share an export value.
   */
  getSelectedIndices(): number[] {
    const options = this.getOptions();
    const I = this.dict.lookup(PDFName.of('I'));
    const stored = I instanceof PDFArray ? I.asArray() : [];
    const unused = stored.flatMap((i) =>
      i instanceof PDFNumber ? [i.asNumber()] : [],
    );

    return this.getValues().map((value) => {
      const candidates = findIndicesOfValue(options, value.decodeText());
      const position = unused.findIndex((i) => candidates.includes(i));
      if (position !== -1) return unused.splice(position, 1)[0];
      return candidates[0] ?? -1;
    });
  }

  /**
   * Get the text that should be displayed for each of the [[getValues]].
   */
  getSelectedDisplayTexts(): string[] {
    const options = this.getOptions();
    const values = this.getValues();
    return this.getSelectedIndices().map((index, idx) =>
      (options[index]?.display ?? values[idx]).decodeText(),
    );
  }

  getValues(): (PDFString | PDFHexString)[] {
    const v = this.V();

    if (v instanceof PDFString || v instanceof PDFHexString) return [v];

    if (v instanceof PDFArray) {
      const values: (PDFString | PDFHexString)[] = [];

      for (let idx = 0, len = v.size(); idx < len; idx++) {
        const value = v.lookup(idx);
        if (value instanceof PDFString || value instanceof PDFHexString) {
          values.push(value);
        }
      }

      return values;
    }

    return [];
  }

  Opt(): PDFArray | PDFString | PDFHexString | undefined {
    return this.dict.lookupMaybe(
      PDFName.of('Opt'),
      PDFString,
      PDFHexString,
      PDFArray,
    );
  }

  setOptions(
    options: {
      value: PDFString | PDFHexString;
      display?: PDFString | PDFHexString;
    }[],
  ) {
    const newOpt = new Array<PDFArray>(options.length);
    for (let idx = 0, len = options.length; idx < len; idx++) {
      const { value, display } = options[idx];
      newOpt[idx] = this.dict.context.obj([value, display || value]);
    }
    this.dict.set(PDFName.of('Opt'), this.dict.context.obj(newOpt));
  }

  getOptions(): {
    value: PDFString | PDFHexString;
    display: PDFString | PDFHexString;
  }[] {
    const Opt = this.Opt();

    // Not supposed to happen - Opt _should_ always be `PDFArray | undefined`
    if (Opt instanceof PDFString || Opt instanceof PDFHexString) {
      return [{ value: Opt, display: Opt }];
    }

    if (Opt instanceof PDFArray) {
      const res: {
        value: PDFString | PDFHexString;
        display: PDFString | PDFHexString;
      }[] = [];

      for (let idx = 0, len = Opt.size(); idx < len; idx++) {
        const item = Opt.lookup(idx);

        // If `item` is a string, use that as both the export and text value
        if (item instanceof PDFString || item instanceof PDFHexString) {
          res.push({ value: item, display: item });
        }

        // If `item` is an array of one, treat it the same as just a string,
        // if it's an array of two then `item[0]` is the export value and
        // `item[1]` is the text value
        if (item instanceof PDFArray) {
          if (item.size() > 0) {
            const first = item.lookup(0, PDFString, PDFHexString);
            const second = item.lookupMaybe(1, PDFString, PDFHexString);
            res.push({ value: first, display: second || first });
          }
        }
      }

      return res;
    }

    return [];
  }
}

export default PDFAcroChoice;
