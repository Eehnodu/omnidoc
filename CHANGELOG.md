# Changelog

Notable changes to omnidoc, newest first. Version numbers follow the release tags; installers for each version are on the [Releases](https://github.com/Eehnodu/omnidoc/releases) page.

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
