# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

- `PDFDocument.embedSeparation` embeds a Separation (spot) color space.
  `tint()` returns a color that drawing methods paint with a named
  colorant (`PANTONE 123 C`, `CutContour`, varnish, ...). The alternate
  Grayscale, RGB, or CMYK color is used when the output device does not
  have that colorant. Form field appearances still accept only Grayscale,
  RGB, and CMYK.
- Drawing methods accept `overprint`, `borderOverprint` and `overprintMode`.
  Overprint writes `/OP` and `/op` on the graphics state so print jobs can
  keep the colorants underneath, including black CMYK text, spot-colour
  marks and cut contours. When overprint is enabled and `overprintMode` is
  omitted, `/OPM 1` is written so a DeviceCMYK component of 0 leaves that
  plate unchanged. `drawSvg` forwards the same options to the shapes it
  draws.
- `widthOfTextAtSize` no longer adds kerning for the standard 14 fonts.
  `drawText` never applies kerning, so the measured width was shorter than
  the drawn text for pairs such as "AV" or "To", which misplaced centred and
  right-aligned text and wrapped lines too late. Custom fonts already measured
  without kerning.
- `PDFForm.flatten()` also flattens orphaned widget annotations whose `/FT`
  and `/V` are inherited from `/Parent` (#153).
- Limit decoded stream size to `maxDecodedStreamLength`.
  `PDFDocument.load` accepts `maxDecodedStreamLength` (default 256 MiB) and
  throws `DecodedStreamTooLargeError` when a stream exceeds that bound.
  The limit stays on the loaded document and can be changed with
  `setMaxDecodedStreamLength`.
- `drawSvgPath` reads SVG path data with a grammar-aware tokenizer. Compact
  arc flags such as `a10 10 0 0110-10` are parsed correctly, and tabs or
  newlines in a path are treated as whitespace. Invalid path data stops at
  the first error, as required by the SVG spec (#166).
- Open PDFs whose catalog, page tree or pages have no `/Type`. The missing
  entries are written on save.
- Interlaced PNGs decode to the correct pixels. Average on the first row of a
  pass, empty Adam7 passes, and images over 268 MB no longer corrupt the
  image (#200).
- Saves compress the catalog, page tree and pages into object streams again.
  Encrypted documents keep the catalog and encryption dictionary
  uncompressed. Documents opened with `ignoreEncryption` are written without
  object streams.
- `drawSvg` follows SVG paint defaults: shapes and text with no `fill` are
  black, `fill="none"` and `stroke="none"` override inherited colors, and a
  `<line>` with no `stroke` is left undrawn.
- `drawSvg` uses the SVG initial `stroke-width` of 1, so a stroked `<rect>`,
  `<circle>` or `<ellipse>` without a width is outlined. A width of 0 draws
  no stroke, including on `<line>`.
- Choice fields store export values in `/V` when `select()` is called with a
  display text or an export value. `getSelected()` returns those stored
  values, and `getExportValues()` lists the export value of each option.
  Appearances still draw the display text (#195).
- **Breaking:** `PDFDocument.load(..., { password })` keeps the document
  encrypted (`isEncrypted` stays true). `save()` reuses the original file key
  and `/ID`, including for incremental updates. Call `decrypt()` before
  `save()` to write an unencrypted file; PDF/A conversion also requires that
  step. Changing RC4 or AES-128 passwords or permissions changes the file
  key and requires `save({ rewrite: true })`.
- Encrypt strings written outside object streams when saving a password-
  protected document, including catalog, Info, annotation, and stream
  dictionary strings (#183). Signature dictionaries stay uncompressed, their
  `/Contents` is left in the clear on write and on decrypt, including when
  `/Contents` is an indirect string (#172), and saving no longer mutates the
  in-memory document. Metadata streams stay clear on read and on save when
  `/EncryptMetadata` is false. An object rewritten into an object stream is
  not decrypted twice. V4/V5 documents honor `/StrF`, `/StmF`, `/EFF` and
  `/Identity` on decrypt and, when the original `/Encrypt` dictionary is
  kept, on save.
- Stop small malformed PDFs from hanging or crashing the parser: stop reading
  XRef stream entries at the end of the data, reject object streams that parse
  the same bytes many times, and enter each page tree node once in `getPages()`.
- Keep the last byte of LF streams that end in `0x0D`, including streams whose
  `/Length` is an indirect object (#180).
- Resolve forward indirect `/Length` values after the integer is parsed, so
  stream bodies containing `endstream` are no longer truncated.
- Resolve `trailerInfo` from the final `startxref` chain, and leave
  cross-reference streams unencrypted while decrypting, so linearized and
  encrypted PDFs keep the authoritative `/ID`.
- Re-escape decrypted literal strings so titles and other metadata that
  contain `\`, `(` or `)` survive `save()` after unlocking a document.
- Treat `stream` as a nested stream keyword only when it is followed by
  CR LF or LF, so fallback scanning no longer stops on payload text such as
  `(A stream of text)`.
- Build custom-font `/W` widths and ToUnicode maps from the glyphs
  `encodeText` actually emitted, for both subset and full embedding, so
  ligatures and other shaper-only glyphs keep their advance width. Re-embed
  those dictionaries in place when later text adds glyphs (#190).
- `getAttachments()` and `detach()` no longer throw when an embedded file has
  no `/Params` dictionary, which is optional in the PDF spec (#112).

## [2.11.1]

- Fix Node ESM consumers of the `es/` build: JSON font/encoding imports now
  include `with { type: 'json' }`, which Node 20.19+ / 22+ require. Without it,
  `import '@cantoo/pdf-lib'` failed at module load with
  `ERR_IMPORT_ATTRIBUTE_MISSING` (e.g. Astro prerender/SSR). The CJS build was
  already fine.

## [2.11.0]

- Keep the modular TypeScript UPNG rewrite and port Photopea's current
  `quantize` (KD-tree + k-means), `framize`, and lossy `cnum` encode into it
  (`quantize.ts`, `framize.ts`, `dither.ts`). Drop the temporary Hopding
  `UPNG.js` restore; compression stays on [`fflate`](https://www.npmjs.com/package/fflate).
- Document Cantoo fork benefits vs upstream in the root README and in
  `@cantoo/upng` / `@cantoo/standard-fonts` READMEs.
- Modernize `@cantoo/standard-fonts` metric scripts (`fs/promises` + Node
  `Buffer`, shared `compressJson` helper, `yarn standard-fonts:metrics` via
  esbuild). Remove the legacy `Makefile.js` / shelljs / ts-node / `mz` /
  `base64-arraybuffer` path.
- Replace `color` with [`culori`](https://culorijs.org/) for CSS color string
  parsing (`colorString`). Move `html-entities` to a peer dependency (also
  pulled in by `node-html-better-parser`). Drop unused `node-fetch` /
  `@types/node-fetch` / `@types/color`. Align ESLint 9 with
  `@typescript-eslint` v8 and `@eslint/js` v9; upgrade Husky to v9 and
  TypeScript to v5 (`@types/culori` as a devDependency).
- Vendor `@cantoo/upng` and `@cantoo/standard-fonts` under `src/packages/`
  (publishable subpackages + `@cantoo/pdf-lib/upng` /
  `@cantoo/pdf-lib/standard-fonts` exports). Replace `pako` with
  [`fflate`](https://www.npmjs.com/package/fflate) for FlateDecode compression
  and the vendored packages (aligned with `@cantoo/fontkit`).
- First npm releases of [`@cantoo/upng`](https://www.npmjs.com/package/@cantoo/upng)
  and [`@cantoo/standard-fonts`](https://www.npmjs.com/package/@cantoo/standard-fonts)
  (`1.0.0`).

## [2.10.0]

- Prefer Cantoo's maintained [`@cantoo/fontkit`](https://www.npmjs.com/package/@cantoo/fontkit)
  (≥2.0.9) for custom font embedding (devDependency, docs, web/Deno demos). It
  ships TypeScript types, a default export, and UMD builds
  (`dist/fontkit.umd.js` / `dist/fontkit.umd.min.js`). Upstream `fontkit` and
  `@pdf-lib/fontkit` remain supported via `registerFontkit`. Dropped the
  `@types/fontkit` devDependency.

## [2.9.2]

- Decrypt PDFs whose `/Encrypt` crypt filters (`/CF`, `/StdCF`, …) are
  indirect objects (e.g. iText 2.x). `CipherTransformFactory` now resolves
  those entries with `lookup` instead of `get`.

## [2.9.1]

- `PDFDocument.encrypt()` defaults to AES-256 (`/V 5`, `/R 6`, ISO 32000-2
  Algorithm 2.B) and accepts `algorithm` (`'AES-256'`, `'AES-128'`,
  `'RC4-128'`, `'RC4-40'`). RC4 requires `allowWeakCryptography: true`. The
  PDF header is raised to the minimum version the chosen cipher needs, and
  AES-256 on PDF 1.7 declares Adobe extension level 8. On Node 20.16+/22.3+,
  Algorithm 2.B uses the built-in `crypto` module when available (with a
  JavaScript fallback).
- `PDFDocument.encrypt()` no longer selects the cipher from the PDF header
  version (1.4 → RC4, 1.7 → AES-128, `1.7ext3` → AES-256 R5). It always
  defaults to AES-256 revision 6; pass `algorithm` for the older handlers.

## [2.9.0]

- `embedFacturX()` writes Factur-X `fx:ConformanceLevel` as `BASIC WL` (with a
  space), matching the profile URN. `'BASIC_WL'` is still accepted and
  normalised to the spaced form.
- `PDFDocument.convertToPDFA()` now Flate-compresses the OutputIntent ICC
  profile (`/Filter /FlateDecode`). PDF/A permits this on ICC streams; the XMP
  packet stays uncompressed.
- Drop the discontinued `crypto-js` dependency (and `@types/crypto-js`).
  Document encryption now uses the AES / RC4 / MD5 / SHA-256 implementations
  already vendored in `src/core/crypto.ts` for decryption, plus the Web Crypto
  API (`crypto.getRandomValues`) for secure randomness. No public API changed,
  and output is byte-for-byte identical given the same randomness.
- **`PDFDocument.encrypt()` now requires `crypto.getRandomValues`** — available
  in modern browsers, Node >= 18, Deno, and Bun. On Node < 18, or in React
  Native without a polyfill such as `react-native-get-random-values`,
  `encrypt()` throws a descriptive error instead of silently working (`crypto-js`
  4.2 fell back to `require('crypto')`). Nothing else in `pdf-lib` is affected.

## [2.8.4]

- `EmbedFontOptions.postscriptName` to select a face from TrueType/DFont
  collections (`.ttc` / `.dfont`) when embedding with fontkit.
- Harden custom-font / fontkit interop for upstream `fontkit` v2 and
  `@types/fontkit` (font collections, optional font tables, subset
  `includeGlyph` return values).
- Document the Node ESM `import * as fontkit from 'fontkit'` form for
  `registerFontkit` (upstream `fontkit` v2 has no default export).

## [2.8.2]

- Optional content (PDF layers) helpers: `PDFDocument.getOptionalContentGroups()`
  and `PDFDocument.setOptionalContentGroupVisibility()` update the default
  `/OCProperties` `/D` configuration (`/ON`, `/OFF`, `/BaseState`) so viewers
  open layers in the requested state. Also available via
  `catalog.getOCProperties()`.

## [2.8.1]

- `PDFPage.extractContents()` returns typed `PdfAsset[]` (text, images, and
  approximate vector `graphics` as SVG) from page content streams. Text is
  decoded via ToUnicode / WinAnsi and includes `x`, `y`, `fontSize`, and
  `fontFamily`. Image XObjects become JPEG or PNG bytes with page-space
  position. Painted paths become `kind: 'graphics'` with `getSvg()`. Form
  XObjects are traversed. Path-outlined text is not extracted as text.
- Keep catalog name trees for embedded files and document JavaScript in PDF
  lexical order by re-sorting flat `/Names` entries on insert (required by
  ISO 32000). Existing `/Kids` trees and other incompatible name-tree shapes
  are left untouched instead of creating an invalid sibling `/Names` array.
- `PDFForm.flatten()` now also flattens orphaned widget annotations that carry
  field properties (`/FT`, `/V`, …) on the page `Annots` entry but are not
  registered in `AcroForm.Fields` (text fields and stateful checkboxes / radios).
- Prefer maintained upstream [`fontkit`](https://www.npmjs.com/package/fontkit) v2 for custom
  font embedding. Subsetting now supports both `subset.encode()` (fontkit v2+) and
  `subset.encodeStream()` (`@pdf-lib/fontkit`), so existing registrations keep working.
- Upgrade direct `pako` dependency from v1 to v2, and force transitive
  `pako` installs to `^2.2.0` via Yarn `resolutions` / npm `overrides`
  (consumers should mirror this in their own root `package.json`).

### Notes

- Register upstream `fontkit` v2 in Node ESM with `import * as fontkit from 'fontkit'`.
  The package has no default export under the `node/import` condition, so
  `import fontkit from 'fontkit'` throws (`Missing 'default' export`). Bundlers
  and CommonJS still apply interop. `registerFontkit` needs the namespace object
  (it calls `.create`).

## [2.8.0]

- Convert documents to PDF/A-1/2/3 (`1B`, `2B`, `2U`, `3B`, `3U`) with
  `PDFDocument.convertToPDFA()` — OutputIntent (bundled sRGB), `/ID`, and XMP
  kept in sync with the Info dictionary on save.
- Embed Factur-X / ZUGFeRD invoice XML with `embedFacturX()` (PDF/A-3 hybrid +
  required XMP).
- Work with XFA forms: read signature fields, scripts, and related helpers on
  `PDFForm`.
- HTML closing tags that span multiple lines are parsed correctly.
- Saved PDFs keep their original `%PDF-x.y` header (writers no longer always
  force 1.7). Object streams on older files bump the header to 1.7 when needed.

### Notes

- PDF/A / Factur-X helpers add the structural pieces only — they do not rewrite
  page content or generate/validate invoice XML. Use embedded fonts and validate
  with veraPDF (and a Factur-X checker for e-invoices).

[2.9.1]: https://github.com/cantoo-scribe/pdf-lib/compare/v2.9.0...HEAD
[2.9.0]: https://github.com/cantoo-scribe/pdf-lib/compare/v2.8.4...v2.9.0
[2.8.4]: https://github.com/cantoo-scribe/pdf-lib/compare/v2.8.2...v2.8.4
[2.8.2]: https://github.com/cantoo-scribe/pdf-lib/compare/v2.8.1...v2.8.2
[2.8.1]: https://github.com/cantoo-scribe/pdf-lib/compare/v2.8.0...v2.8.1
[2.8.0]: https://github.com/cantoo-scribe/pdf-lib/compare/v2.7.4...v2.8.0
