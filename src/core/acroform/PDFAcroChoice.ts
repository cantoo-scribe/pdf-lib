import PDFAcroTerminal from './PDFAcroTerminal';
import PDFHexString from '../objects/PDFHexString';
import PDFString from '../objects/PDFString';
import PDFArray from '../objects/PDFArray';
import PDFName from '../objects/PDFName';
import PDFNumber from '../objects/PDFNumber';
import { AcroChoiceFlags } from './flags';
import { InvalidAcroFieldValueError, MultiSelectValueError } from '../errors';

type ChoiceOption = {
  value: PDFString | PDFHexString;
  display: PDFString | PDFHexString;
};

/** Match `text` by display or export. The other field is used only if needed. */
const matchOptions = (
  options: ChoiceOption[],
  text: string,
  prefer: 'export' | 'display' = 'export',
) => {
  const keys =
    prefer === 'display'
      ? (['display', 'value'] as const)
      : (['value', 'display'] as const);
  for (let idx = 0, len = keys.length; idx < len; idx++) {
    const key = keys[idx];
    const indices = options.flatMap((option, optionIdx) =>
      option[key].decodeText() === text ? [optionIdx] : [],
    );
    if (indices.length > 0) return indices;
  }
  return [];
};

class PDFAcroChoice extends PDFAcroTerminal {
  /**
   * Select options by display text or export value. `/V` stores export values.
   * Unmatched text is kept as-is, for editable combo boxes.
   */
  selectOptions(texts: string[], merge = false) {
    const options = this.getOptions();
    const values: (PDFString | PDFHexString)[] = [];
    const indices: number[] = [];

    const add = (index: number, fallback: string) => {
      if (index >= 0 && indices.includes(index)) return;
      const value = index >= 0 ? options[index].value.decodeText() : fallback;
      if (index < 0 && values.some((entry) => entry.decodeText() === value)) {
        return;
      }
      values.push(PDFHexString.fromText(value));
      indices.push(index);
    };

    if (merge) {
      const existingValues = this.getValues();
      const existingIndices = this.getSelectedIndices();
      for (let idx = 0, len = existingValues.length; idx < len; idx++) {
        add(existingIndices[idx], existingValues[idx].decodeText());
      }
    }

    for (let idx = 0, len = texts.length; idx < len; idx++) {
      const text = texts[idx];
      add(matchOptions(options, text, 'display')[0] ?? -1, text);
    }

    this.writeValues(values, indices);
  }

  setValues(values: (PDFString | PDFHexString)[]) {
    this.writeValues(values);
  }

  valuesAreValid(values: (PDFString | PDFHexString)[]): boolean {
    const options = this.getOptions();
    for (let idx = 0, len = values.length; idx < len; idx++) {
      if (matchOptions(options, values[idx].decodeText()).length === 0) {
        return false;
      }
    }
    return true;
  }

  /** Recompute `/I` from the given values. */
  updateSelectedIndices(values: (PDFString | PDFHexString)[]) {
    this.writeSelectedIndices(values);
  }

  /**
   * Index in `/Opt` for each `/V` entry, or `-1` when the value is not an
   * option. `/I` is only used to tell apart options that share an export value.
   */
  getSelectedIndices(): number[] {
    const options = this.getOptions();
    const unused: number[] = [];
    const I = this.dict.lookupMaybe(PDFName.of('I'), PDFArray);
    if (I) {
      for (let idx = 0, len = I.size(); idx < len; idx++) {
        const value = I.lookupMaybe(idx, PDFNumber);
        if (value) unused.push(value.asNumber());
      }
    }

    return this.getValues().map((value) => {
      const candidates = matchOptions(options, value.decodeText());
      const position = unused.findIndex((index) => candidates.includes(index));
      if (position !== -1) return unused.splice(position, 1)[0];
      return candidates[0] ?? -1;
    });
  }

  /** Display text for each selected value, or the raw value if unmatched. */
  getSelectedDisplayTexts(): string[] {
    const options = this.getOptions();
    const values = this.getValues();
    return this.getSelectedIndices().map((index, idx) =>
      (index >= 0 ? options[index].display : values[idx]).decodeText(),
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
      value: ChoiceOption['value'];
      display?: ChoiceOption['display'];
    }[],
  ) {
    const newOpt = new Array<PDFArray>(options.length);
    for (let idx = 0, len = options.length; idx < len; idx++) {
      const { value, display } = options[idx];
      newOpt[idx] = this.dict.context.obj([value, display || value]);
    }
    this.dict.set(PDFName.of('Opt'), this.dict.context.obj(newOpt));
  }

  getOptions(): ChoiceOption[] {
    const Opt = this.Opt();

    // Not supposed to happen - Opt _should_ always be `PDFArray | undefined`
    if (Opt instanceof PDFString || Opt instanceof PDFHexString) {
      return [{ value: Opt, display: Opt }];
    }

    if (Opt instanceof PDFArray) {
      const res: ChoiceOption[] = [];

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

  private writeValues(
    values: (PDFString | PDFHexString)[],
    selectedIndices?: number[],
  ) {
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

    this.writeSelectedIndices(values, selectedIndices);
  }

  private writeSelectedIndices(
    values: (PDFString | PDFHexString)[],
    selectedIndices?: number[],
  ) {
    const options = this.getOptions();
    const defaultIndices = values.map(
      (value) => matchOptions(options, value.decodeText())[0] ?? -1,
    );
    const indices = selectedIndices ?? defaultIndices;
    const storedIndices = indices.filter((index) => index >= 0);

    // `/I` is needed for multi-select, or when a shared export value requires
    // recording an option other than the first match.
    const needsIndices =
      values.length > 1 ||
      (indices.length > 0 && indices[0] !== defaultIndices[0]);

    if (needsIndices && storedIndices.length > 0) {
      const sorted = [...storedIndices].sort((a, b) => a - b);
      this.dict.set(PDFName.of('I'), this.dict.context.obj(sorted));
    } else {
      this.dict.delete(PDFName.of('I'));
    }
  }
}

export default PDFAcroChoice;
