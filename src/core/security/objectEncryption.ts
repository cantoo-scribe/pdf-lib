import PDFArray from '../objects/PDFArray';
import PDFBool from '../objects/PDFBool';
import PDFDict from '../objects/PDFDict';
import PDFHexString from '../objects/PDFHexString';
import PDFName from '../objects/PDFName';
import PDFNumber from '../objects/PDFNumber';
import PDFObject from '../objects/PDFObject';
import PDFRawStream from '../objects/PDFRawStream';
import PDFRef from '../objects/PDFRef';
import PDFStream from '../objects/PDFStream';
import PDFString from '../objects/PDFString';
import PDFObjectStream from '../structures/PDFObjectStream';
import type { EncryptFn } from './PDFSecurity';

const TYPE = PDFName.of('Type');
const SIG = PDFName.of('Sig');
const DOC_TIME_STAMP = PDFName.of('DocTimeStamp');
const BYTE_RANGE = PDFName.of('ByteRange');
const CONTENTS = PDFName.of('Contents');
const XREF = PDFName.of('XRef');
const METADATA = PDFName.of('Metadata');
const FILTER = PDFName.of('Filter');
const STANDARD = PDFName.of('Standard');
const V = PDFName.of('V');
const IDENTITY = PDFName.of('Identity');
const STR_F = PDFName.of('StrF');
const STM_F = PDFName.of('StmF');
const EFF = PDFName.of('EFF');
const EMBEDDED_FILE = PDFName.of('EmbeddedFile');

type DecryptFn = (bytes: Uint8Array) => Uint8Array;

export const identityCrypt: EncryptFn = (bytes) => bytes;

export const isEmbeddedFileStream = (object: PDFObject): boolean =>
  object instanceof PDFStream && object.dict.lookup(TYPE) === EMBEDDED_FILE;

/** V4/V5: missing `/StrF` or `/StmF` defaults to `/Identity`; `/EFF` defaults to `/StmF`. */
export const cryptFilterIsIdentity = (
  encryptDict: PDFDict | undefined,
  kind: 'string' | 'stream' | 'embedded',
): boolean => {
  if (!encryptDict) return false;
  const version = encryptDict.lookup(V);
  if (!(version instanceof PDFNumber) || version.asNumber() < 4) return false;
  const stmf = encryptDict.lookupMaybe(STM_F, PDFName);
  const name =
    kind === 'string'
      ? encryptDict.lookupMaybe(STR_F, PDFName)
      : kind === 'embedded'
        ? (encryptDict.lookupMaybe(EFF, PDFName) ?? stmf)
        : stmf;
  return !name || name === IDENTITY;
};

/**
 * ISO 32000-2 §12.8: `/Type /Sig` or `/Type /DocTimeStamp`. `/Type` is
 * optional, in which case `/ByteRange` identifies the signature dictionary.
 */
export const isSignatureDict = (dict: PDFDict): boolean => {
  const type = dict.lookup(TYPE);
  if (type === SIG || type === DOC_TIME_STAMP) return true;
  return type === undefined && dict.has(BYTE_RANGE);
};

export const isCrossReferenceStream = (object: PDFObject): boolean =>
  object instanceof PDFStream && object.dict.lookup(TYPE) === XREF;

const isEncryptionDict = (object: PDFObject): boolean =>
  object instanceof PDFDict &&
  object.lookup(FILTER) === STANDARD &&
  object.has(V);

export const shouldDecryptStream = (
  dict: PDFDict,
  encryptMetadata: boolean,
): boolean => {
  const type = dict.lookup(TYPE);
  if (type === XREF) return false;
  if (type === METADATA && !encryptMetadata) return false;
  return true;
};

/** ISO 32000-1 §7.6.1: `/EncryptMetadata` defaults to true and applies to V4/V5. */
export const isEncryptMetadataEnabled = (encryptDict?: PDFDict): boolean => {
  if (!encryptDict) return true;
  const version = encryptDict.lookup(V);
  if (!(version instanceof PDFNumber)) return true;
  const v = version.asNumber();
  if (v !== 4 && v !== 5) return true;
  const flag = encryptDict.lookup(PDFName.of('EncryptMetadata'));
  return !(flag instanceof PDFBool) || flag.asBoolean();
};

/**
 * Signature `/Contents` may be an indirect string. Those objects stay in the
 * clear. `/Type` and `/ByteRange` are names and numbers, so this walk works
 * before decryption.
 */
export const collectSignatureContentsRefs = (
  objects: [PDFRef, PDFObject][],
): Set<PDFRef> => {
  const refs = new Set<PDFRef>();
  const seen = new Set<PDFObject>();

  const visit = (object: PDFObject) => {
    if (seen.has(object)) return;
    seen.add(object);

    if (object instanceof PDFDict) {
      if (isSignatureDict(object)) {
        const contents = object.get(CONTENTS);
        if (contents instanceof PDFRef) refs.add(contents);
      }
      const values = object.values();
      for (let idx = 0, len = values.length; idx < len; idx++) {
        visit(values[idx]);
      }
      return;
    }

    if (object instanceof PDFArray) {
      for (let idx = 0, len = object.size(); idx < len; idx++) {
        visit(object.get(idx));
      }
      return;
    }

    if (object instanceof PDFStream) visit(object.dict);
  };

  for (let idx = 0, len = objects.length; idx < len; idx++) {
    visit(objects[idx][1]);
  }
  return refs;
};

const encryptValue = (object: PDFObject, encryptFn: EncryptFn): PDFObject => {
  if (object instanceof PDFString || object instanceof PDFHexString) {
    return PDFHexString.fromBytes(encryptFn(object.asBytes()));
  }
  if (object instanceof PDFDict) return encryptDict(object, encryptFn);
  if (object instanceof PDFArray) {
    const copy = object.clone();
    const items = object.asArray();
    for (let idx = 0, len = items.length; idx < len; idx++) {
      copy.set(idx, encryptValue(items[idx], encryptFn));
    }
    return copy;
  }
  return object;
};

const encryptDict = (dict: PDFDict, encryptFn: EncryptFn): PDFDict => {
  const skipContents = isSignatureDict(dict);
  const copy = new Map<PDFName, PDFObject>();
  const entries = dict.entries();
  for (let idx = 0, len = entries.length; idx < len; idx++) {
    const [key, value] = entries[idx];
    copy.set(
      key,
      skipContents && key === CONTENTS ? value : encryptValue(value, encryptFn),
    );
  }
  return PDFDict.fromMapWithContext(copy, dict.context);
};

/**
 * Encrypted copy of an uncompressed indirect object. The original stays
 * plaintext so the document can be saved again.
 */
export const encryptIndirectObject = (
  object: PDFObject,
  encryptFn: EncryptFn,
  encryptStreamFn: EncryptFn = encryptFn,
): PDFObject => {
  if (object instanceof PDFObjectStream) {
    const copy = object.clone();
    const entries = copy.dict.entries();
    for (let idx = 0, len = entries.length; idx < len; idx++) {
      const [key, value] = entries[idx];
      copy.dict.set(key, encryptValue(value, encryptFn));
    }
    copy.updateContents(encryptStreamFn(copy.getContents()));
    return copy;
  }
  if (object instanceof PDFStream) {
    return PDFRawStream.of(
      encryptDict(object.dict, encryptFn),
      encryptStreamFn(object.getContents()),
    );
  }
  return encryptValue(object, encryptFn);
};

const decryptValue = (object: PDFObject, decryptFn: DecryptFn): PDFObject => {
  if (object instanceof PDFHexString) {
    return PDFHexString.fromBytes(decryptFn(object.asBytes()));
  }
  if (object instanceof PDFString) {
    return PDFString.fromBytes(decryptFn(object.asBytes()));
  }
  if (object instanceof PDFArray) {
    for (let idx = 0, len = object.size(); idx < len; idx++) {
      object.set(idx, decryptValue(object.get(idx), decryptFn));
    }
    return object;
  }
  if (object instanceof PDFDict) {
    decryptDict(object, decryptFn);
    return object;
  }
  return object;
};

const decryptDict = (dict: PDFDict, decryptFn: DecryptFn): void => {
  const skipContents = isSignatureDict(dict);
  const entries = dict.entries();
  for (let idx = 0, len = entries.length; idx < len; idx++) {
    const [key, value] = entries[idx];
    if (skipContents && key === CONTENTS) continue;
    dict.set(key, decryptValue(value, decryptFn));
  }
};

/** Decrypt an uncompressed indirect object in place. */
export const decryptIndirectObject = (
  object: PDFObject,
  decryptFn: DecryptFn,
  encryptMetadata: boolean,
  decryptStreamFn: DecryptFn = decryptFn,
): PDFObject => {
  if (object instanceof PDFRawStream) {
    if (!shouldDecryptStream(object.dict, encryptMetadata)) return object;
    decryptDict(object.dict, decryptFn);
    object.contents = decryptStreamFn(object.contents);
    return object;
  }
  if (object instanceof PDFDict) {
    if (isEncryptionDict(object) || object.lookup(TYPE) === XREF) return object;
    decryptDict(object, decryptFn);
    return object;
  }
  return decryptValue(object, decryptFn);
};

export const decryptStreamContents = (
  stream: PDFRawStream,
  decryptFn: DecryptFn,
  encryptMetadata: boolean,
): Uint8Array =>
  shouldDecryptStream(stream.dict, encryptMetadata)
    ? decryptFn(stream.contents)
    : stream.contents;
