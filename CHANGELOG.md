# Changelog

Notable changes to omnidoc, newest first. Version numbers follow the release tags; installers for each version are on the [Releases](https://github.com/Eehnodu/omnidoc/releases) page.

## [0.4.0] - 2026-12-22

### Added

- Batch conversion to more formats: HWP · HWPX · DOCX · DOC → TXT · Markdown · HTML, Excel → CSV (one file per sheet), PowerPoint → TXT outline, PDF → DOCX · TXT · PNG · JPG (one picture per page).
- **PDF 하나로 묶기**: when converting to PDF, also join the results into one PDF in list order. Existing PDF files can be added to the list and are joined as they are.
- Drag files onto the window to convert right away: format zones appear next to the usual "open" area, and dropping on one starts the conversion.
- Conversion shortcuts on the start screen (HWP → PDF, PDF → Word and so on).

### Changed

- The conversion dialog was redesigned: formats are picked from chips, each file shows its source and target format, formats that none of the added files can be turned into are dimmed, and files that cannot be converted are skipped instead of reported as failures.

## [0.3.0] - 2026-12-17

### Added

- Save as PDF from the HWP · Word, Excel and PowerPoint editors (**PDF로 저장**).
- Convert between formats with **다른 이름 · 다른 형식으로 저장**: HWP ↔ HWPX, HWP · HWPX → DOCX, DOCX → HWP · HWPX. A message lists anything that could not be carried over (for example comments and bookmarks).
- Batch conversion (**변환** in the toolbar, **여러 파일 PDF로** on the start screen): turn many HWP · HWPX · DOCX · DOC · XLSX · XLS · CSV · PPTX · PPT files into PDF at once, or many HWP · HWPX · DOCX files into another of those three formats.

### Fixed

- Printing HWP · HWPX · Word and Excel documents produced blank pages. All editors now print through one shared print layout.
- Excel printing: fit-to-width no longer pushes the last column to an extra page, every print area is printed (not only the first), and pictures outside the used cells are included.
- HWP: the text-wrap setting of tables, pictures and shapes was read with the wrong codes, so objects set to "top and bottom", "behind text" or "in front of text" were laid out as a different mode.
- HWP: fixed, minimum and "space between lines" line spacing was read at twice its size, and written at twice its size when such a paragraph was edited.

### Known limitations

- On macOS a PDF is written with the paper size of the first page; documents that mix paper sizes or orientations come out on that one size. Windows writes each page at its own size.
- HWP and HWPX files produced by conversion are built from scratch and have been checked against the structure of Hancom sample files, but not opened in Hancom Office during development.

## [0.2.5] - 2026-12-15

### Fixed

- HWP files saved by omnidoc could fail to open in Hancom Office on other PCs. HWP documents and new VBA projects are now written as OLE compound files version 3 (512-byte sectors).

### Changed

- The project is now published under the MIT License.

## [0.2.4] - 2026-12-01

### Added

- Open Hangul 97 (HWP 3.0) documents. They are converted to HWPX on open and saved as `.hwpx`.
- Open password-protected HWP documents: HWP 5.0 at the "normal" level (Hangul 2007 and later) and Hangul 97. Saving removes the password, after asking.
- About dialog (click the version in the status bar) with the notice required by Hancom's published HWP specification and the full third-party license texts.

## [0.2.3] - 2026-12-01

### Added

- Open and edit Word, Excel and PowerPoint 97–2003 files (DOC · XLS · PPT). They are converted on open and saved as DOCX · XLSX · PPTX.

## [0.2.2] - 2026-12-01

### Added

- PowerPoint macro-enabled files, slide shows and templates (PPTM · PPSX · PPSM · POTX · POTM). A PPSX opens directly as a slide show.

### Changed

- Grouping shapes in PowerPoint now moves their animations to the group instead of dropping them.
- The in-app updater only accepts update packages whose signed version matches.

## [0.2.1] - 2026-12-01

### Added

- In-app updates: an update button appears in the top-right corner when a new release is available. Versions 0.2.0 and earlier have to be updated by hand once.

### Changed

- New app icon.

## [0.2.0] - 2026-12-01

### Added

- PowerPoint (PPTX): viewing, editing, saving and slide shows with transitions, animations and presenter view.

## [0.1.1] - 2026-10-30

### Fixed

- macOS: Latin letters, digits and punctuation in body text were drawn in Wingdings. Symbol fonts are now used only for symbol characters, and Apple's Korean fonts are used as fallbacks.

## [0.1.0] - 2026-10-30

First release, with installers for Windows and macOS (Apple silicon and Intel).

### Added

- HWP 5.0 and HWPX: viewing, editing and saving back to the same format while preserving untouched content.
- DOCX: viewing, editing and saving, including tracked changes and comments display.
- XLSX · XLSM · CSV: viewing, editing and saving, with a formula engine, charts, pivot tables, conditional formatting and a VBA interpreter.
- PDF: viewing, annotations, text and page editing, forms, redaction, encryption, OCR (Windows) and export.
- TXT and Markdown viewers with automatic encoding detection.
- File associations on Windows, recent documents, printing.

[0.2.5]: https://github.com/Eehnodu/omnidoc/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/Eehnodu/omnidoc/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/Eehnodu/omnidoc/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/Eehnodu/omnidoc/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/Eehnodu/omnidoc/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/Eehnodu/omnidoc/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/Eehnodu/omnidoc/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/Eehnodu/omnidoc/releases/tag/v0.1.0
