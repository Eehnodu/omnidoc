<p align="center"><img src="src-tauri/icons/icon.png" width="96" alt=""></p>
<h1 align="center">omnidoc</h1>
<p align="center">Open, edit and save HWP · Word · Excel · PowerPoint · PDF documents in one desktop app,<br>without Hancom Office or Microsoft Office.</p>

<p align="center">English · <a href="README.ko.md">한국어</a></p>

<p align="center">
  <a href="https://github.com/Eehnodu/omnidoc/releases/latest"><img src="https://img.shields.io/github/v/release/Eehnodu/omnidoc" alt="Latest release"></a>
  <a href="https://github.com/Eehnodu/omnidoc/actions/workflows/ci.yml"><img src="https://github.com/Eehnodu/omnidoc/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/Eehnodu/omnidoc/releases"><img src="https://img.shields.io/github/downloads/Eehnodu/omnidoc/total" alt="Downloads"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/Eehnodu/omnidoc" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS-blue" alt="Windows and macOS">
</p>

<p align="center"><img src="docs/images/hwp.png" width="860" alt="An HWPX document open for editing in omnidoc"></p>

## Why omnidoc

HWP (`.hwp` / `.hwpx`) is the document format used across Korean government offices, schools and many companies. Forms, notices and applications are routinely distributed as HWP files, and they often have to be filled in and sent back in the same format. Doing that normally requires Hancom Office.

omnidoc is a free, open-source desktop app that reads **and writes** HWP natively, next to the Office formats and PDF that usually arrive in the same email:

- **No office suite needed.** The HWP 5.0, HWPX, DOCX, XLSX and PDF readers and writers are implemented in this repository in Rust; PPTX and the legacy binary formats are handled in TypeScript. Nothing is converted through an installed office suite or a cloud service.
- **Saves back to the original format.** Only the parts you changed are rewritten. Everything else in the file is carried over from the original as is, so content omnidoc does not understand is not lost on save.
- **Works offline.** Documents are read and written locally and are never uploaded. The app itself goes online only to check GitHub Releases for updates.
- **Small.** Built on [Tauri 2](https://tauri.app), which uses the system web view instead of bundling a browser. The Windows installer is about 9 MB.

> The user interface is currently in Korean.

## Download

Get the latest installer from [Releases](https://github.com/Eehnodu/omnidoc/releases/latest).

| Platform | File |
|---|---|
| Windows 10 · 11 (x64) | `omnidoc_*_x64-setup.exe` |
| macOS, Apple silicon | `omnidoc_*_aarch64.dmg` |
| macOS, Intel | `omnidoc_*_x64.dmg` |

The macOS build is not signed with an Apple Developer certificate. After moving the app to Applications, run this once in Terminal:

```bash
xattr -cr /Applications/omnidoc.app
```

From 0.2.1 on, the app updates itself: an **Update x.y.z** button appears in the top-right corner when a new release is out. Update packages are installed only after their signature is verified.

Text recognition (OCR) and the system spelling dictionary are available on Windows only. Linux builds are not provided yet.

## Supported formats

| Format | View | Edit | Save |
|---|:-:|:-:|---|
| HWP 5.0 · HWPX | ✓ | ✓ | Same format |
| DOCX | ✓ | ✓ | Same format |
| XLSX · XLSM | ✓ | ✓ | Same format (VBA project kept) |
| PPTX · PPTM · PPSX · PPSM · POTX · POTM | ✓ | ✓ | Same format, plus slide show |
| PDF | ✓ | ✓ | PDF (encrypted PDFs included) |
| CSV | ✓ | ✓ | CSV or XLSX |
| TXT · MD | ✓ | | Encoding auto-detected (UTF-8 · EUC-KR · UTF-16) |
| DOC · XLS · PPT (97–2003) | ✓ | ✓ | Converted on open, saved as DOCX · XLSX · PPTX ([details](docs/legacy-office.md)) |
| HWP 3.0 (Hangul 97) | ✓ | ✓ | Converted on open, saved as HWPX ([details](docs/hwp-legacy.md)) |

### Conversion

| From | To |
|---|---|
| HWP · HWPX · DOCX · DOC | PDF |
| XLSX · XLSM · XLS · CSV | PDF |
| PPTX · PPT and the other PowerPoint types | PDF |
| HWP | HWPX · DOCX |
| HWPX | HWP · DOCX |
| DOCX | HWP · HWPX |
| HWP · HWPX · DOCX · DOC | TXT · Markdown · HTML |
| XLSX · XLSM · XLS | CSV (one file per sheet) |
| PDF | Word · Excel · images (PNG · JPG) · text |
| Several PDFs, or files converted to PDF | one joined PDF |
| PowerPoint | PNG images · TXT outline |
| CSV | XLSX |

Almost all of these can run on many files at once from the conversion dialog, or by dragging files onto the window and dropping them on a format ([details](docs/convert.md)).

Password-protected HWP documents (HWP 5.0 "normal" level from Hangul 2007 on, and Hangul 97) open after entering the password.

## Features

<table>
<tr>
<td width="50%"><img src="docs/images/excel.png" alt="Spreadsheet editor with an Excel-style ribbon"></td>
<td width="50%"><img src="docs/images/powerpoint.png" alt="Presentation editor with slide thumbnails"></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/pdf.png" alt="PDF viewer with page thumbnails and editing tabs"></td>
<td width="50%"><img src="docs/images/hwp.png" alt="HWPX document with the editing toolbar"></td>
</tr>
</table>

<sub>Screenshots are taken from the browser preview (`npm run dev`) with the sample files in this repository.</sub>

### HWP and Word

- Rendering: character and paragraph formatting, tables, pictures, shapes and text boxes, headers and footers, footnotes and endnotes, paragraph numbering, multi-column layout, equations, old Hangul (Hanyang PUA)
- Word: tracked changes and comments are shown
- Editing: text, character and paragraph formatting, table structure (insert and delete rows and columns, merge and split cells), pictures, footnotes, hyperlinks, page setup, find and replace, undo and redo, printing
- Save as PDF, or as another format (HWP ↔ HWPX ↔ DOCX); what cannot be carried over is listed after saving

### Excel

- A formula engine with 240+ functions, dynamic array spilling and structured references
- Cell formatting, conditional formatting, data validation, filters and sorting, an Excel-style tabbed ribbon
- Tables, charts, pivot tables with slicers and timelines, sparklines, outlines, sheet protection
- Objects: SVG icons, 3D models (GLB), SmartArt, an equation editor, form controls linked to cells
- A built-in VBA interpreter with an editor, an immediate window and macro recording. Statements that touch files or other programs are not executed
- Printing with page setup (paper, margins, scaling, print areas, titles, headers and footers) and save as PDF
- Spell checking, queries and connections (view Power Query M, refresh text and CSV sources)

### PowerPoint

- Rendering: master and layout inheritance, theme colors and fonts, preset shapes, freeforms and groups, pictures, tables, charts
- Editing: text, shapes, text boxes, pictures and tables; move, resize, rotate, align and group; fill, outline and shadow; ink; slide layouts, backgrounds, slide size and theme; headers and footers, notes, comments, find and replace
- Slide show: 18 transitions, entrance · emphasis · exit animations, presenter view with notes and timer, pen and laser pointer
- Export slides as PNG images or as a PDF (slides or notes pages)

### PDF

- Viewing: page thumbnails, bookmarks, search, text selection, links, layers, attachments, signature information; continuous, two-page, single-page and full-screen modes; read aloud
- Annotations: highlight, underline, strikeout, squiggly, notes, text boxes, ink, lines, arrows, shapes, polygons, stamps, signatures, distance and area measurement, replies and status, XFDF import and export
- Editing: add text, edit text on the page, pictures, whiteout, links, watermarks, headers and footers, backgrounds, page numbers, Bates numbers, OCR (Windows)
- Pages: reorder, rotate, delete, duplicate, insert blank pages or pages from other PDFs and images, replace, crop, extract, split
- Forms and security: fill in and create form fields, flatten; redaction that actually removes the text, images and paths underneath; passwords (AES-256 · AES-128); remove hidden information; compare documents; export to Word, Excel, images and text

## How saving works

Document formats carry far more than any one editor understands. To avoid losing that, omnidoc keeps the original file in memory and writes back only what was edited:

- **HWP**: untouched records are copied from the original record stream; changed paragraphs and tables are re-encoded.
- **HWPX · DOCX · XLSX · PPTX**: untouched package parts are copied byte for byte; changed XML is patched in place.
- **PDF**: changed and added objects are written either as an incremental update appended to the original file or as a full rewrite; font subsets and annotation appearances are generated in Rust.

The writers are covered by round-trip tests and a randomized edit-and-save test (`src-tauri/src/formats/edit_fuzz.rs`) that edits documents at random, saves them, and checks that re-reading gives the edited text back.

## Known limitations

- Hangul 2.x and older files, HWP passwords from Hangul 2004 and earlier or at the "high" level, and password-protected HWPX cannot be opened.
- A password-protected HWP is saved without its password (the app asks first).
- Legacy formats (DOC · XLS · PPT, HWP 3.0) are saved in their modern counterpart, not in the original format.
- In PowerPoint, SmartArt and charts are drawn from the picture and cached values saved in the file; new charts, SmartArt, video and audio cannot be inserted. 3D transitions play as a fade.
- Complex layouts may paginate differently from Hancom Office or Word. A PDF saved from omnidoc follows omnidoc's own layout.
- Converting between HWP · HWPX and DOCX writes a new file from what omnidoc understands; comments, bookmarks, OLE objects and a few layout options are not carried over (the app lists them). Charts become pictures.
- On macOS a saved PDF uses the paper size of the first page for every page.

## Build from source

Requirements: Node.js 22+, Rust (stable). On Windows you also need the Visual Studio C++ build tools and WebView2.

```bash
npm install
npm run tauri dev     # run the app
npm run tauri build   # build the installer
```

`npm run dev` opens the UI in a browser at http://localhost:1420 with a mocked backend (`src/dev/mockTauri.ts`), which is enough for most UI work and needs no Rust toolchain.

## Tests

```bash
npm test                      # front end (Vitest)
cd src-tauri && cargo test    # Rust readers and writers
```

Both run in [CI](.github/workflows/ci.yml) on every push and pull request. Sample files for each format are in `test_file/`. Put real documents that must not be published in `test_file/private/`, which is git-ignored.

## Project layout

```
src/                    React UI (one viewer / editor per format)
  component/viewer/     flow (HWP · Word), sheet (Excel), slide (PowerPoint), pdf
  component/convert/    batch conversion dialog and the shared print layout
  lib/legacy/           converters for DOC · XLS · PPT · HWP 3.0 and HWP passwords
src-tauri/src/
  document.rs           format detection (extension + file signature)
  formats/              readers and writers (hwp · hwpx · docx · xlsx · pdf …)
  formats/convert/      HWP ↔ HWPX ↔ DOCX conversion
  print.rs              save the print layout as PDF (WebView2 · WKWebView)
  ocr.rs                Windows OCR
docs/                   design notes per format (Korean)
test_file/              sample documents
```

Stack: Tauri 2 · Rust · React 19 · TypeScript · Vite

## Contributing

Bug reports with a sample file that reproduces the problem are the most useful contribution. See [CONTRIBUTING.md](CONTRIBUTING.md) for how to set up, test and submit changes, and [SECURITY.md](SECURITY.md) for reporting vulnerabilities. Issues and pull requests in Korean or English are both welcome.

Release history is in [CHANGELOG.md](CHANGELOG.md); the release process is described in [docs/releasing.md](docs/releasing.md).

## License

[MIT](LICENSE). Files listed below follow their own licenses (for example, `src/lib/legacy/hwp3code.ts` is under MPL 2.0).

## Third-party notices

- This product was developed with reference to the HWP document file (.hwp) format specification published by Hancom Inc. The notice required by that specification, in its original wording: "본 제품은 한글과컴퓨터의 글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다."
- `test_file/hwp-rs/`: test files from [hwp-rs](https://github.com/hahnlee/hwp-rs), Apache License 2.0 ([source and list](test_file/hwp-rs/README.md), full text in `test_file/hwp-rs/LICENSE`)
- The HWP parser (`src-tauri/src/formats/hwp.rs`) was written from Hancom's published specification. Comments in hwp-rs were consulted only where real files differ from the specification; no code was copied
- Old Hangul conversion uses the KTUG Hanyang PUA table (public domain)
- The Hangul 97 character tables (`src/lib/legacy/hwp3code.ts`) are ported from the [LibreOffice](https://github.com/LibreOffice/core) hwpfilter and remain under MPL 2.0
- Hangul 97 password handling (`src/lib/legacy/hwp3.ts`) follows [rhwp](https://github.com/edwardkim/rhwp) `rhwp-password-crypto` (MIT, Copyright (c) 2025-2026 Edward Kim). HWP 5.0 password handling reimplements the algorithm documented by public reverse-engineered implementations ([hwp-extract](https://github.com/volexity/hwp-extract) BSD-3 · [hwp-crypto](https://github.com/dumoknam/hwp-crypto) MIT · rhwp)
- PDF pages are rendered with [pdf.js](https://github.com/mozilla/pdf.js) (pdfjs-dist, Apache License 2.0). PDF saving (cross-reference tables, encryption, font subsetting, annotation appearances) is written in Rust for this project

Full license texts are also shown in the app (click the version in the status bar).
