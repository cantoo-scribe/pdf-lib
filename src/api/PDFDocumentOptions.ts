import { EmbeddedFileOptions } from '../core/embedders/FileEmbedder';
import { TypeFeatures } from '../types/fontkit';

export enum ParseSpeeds {
  Fastest = Infinity,
  Fast = 1500,
  Medium = 500,
  Slow = 100,
}

export interface AttachmentOptions extends EmbeddedFileOptions {}

export interface SaveOptions {
  useObjectStreams?: boolean;
  addDefaultPage?: boolean;
  objectsPerTick?: number;
  updateFieldAppearances?: boolean;
  rewrite?: boolean;
}

export interface IncrementalSaveOptions {
  objectsPerTick?: number;
  useObjectStreams?: boolean;
}

export interface Base64SaveOptions extends SaveOptions {
  dataUri?: boolean;
}

export interface LoadOptions {
  ignoreEncryption?: boolean;
  parseSpeed?: ParseSpeeds | number;
  throwOnInvalidObject?: boolean;
  warnOnInvalidObjects?: boolean;
  updateMetadata?: boolean;
  capNumbers?: boolean;
  /**
   * Password used to open an encrypted document. The document remains
   * encrypted: `save()` reuses the original file key. Call `decrypt()`
   * before `save()` to write an unencrypted file.
   */
  password?: string;
  forIncrementalUpdate?: boolean;
  preserveXFA?: boolean;
  /**
   * Maximum decoded length of a single stream, in bytes.
   * The same limit is kept on the loaded document and also applies to later
   * decoding, such as `getAttachments()` or content extraction.
   * @default 256 MiB
   */
  maxDecodedStreamLength?: number;
}

export interface CreateOptions {
  updateMetadata?: boolean;
}

export interface EmbedFontOptions {
  subset?: boolean;
  customName?: string;
  features?: TypeFeatures;
  /**
   * For font collections (`.ttc` / `.dfont`), select a face by PostScript name.
   * Ignored for single-font files.
   */
  postscriptName?: string;
}

export interface SetTitleOptions {
  showInWindowTitleBar: boolean;
}
