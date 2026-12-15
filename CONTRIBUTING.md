# Contributing to omnidoc

Thanks for taking the time to help. Issues and pull requests are welcome in **Korean or English**.

한국어로 이슈 · PR 을 올려도 됩니다. 아래 내용의 요약은 [README.ko.md](README.ko.md#기여--문의) 에 있습니다.

## Reporting a bug

The fastest way to get a document bug fixed is a file that reproduces it.

1. Check [existing issues](https://github.com/Eehnodu/omnidoc/issues) first.
2. Open a [bug report](https://github.com/Eehnodu/omnidoc/issues/new/choose) with the omnidoc version (shown at the right end of the status bar), your OS, the file format, and what you expected to see.
3. Attach a sample document if you can. **Do not attach documents that contain personal or confidential information.** Strip the file down to the smallest content that still shows the problem, or describe how to create one. A screenshot next to the same file in Hancom Office / Microsoft Office helps a lot.

Security problems go through a private channel instead; see [SECURITY.md](SECURITY.md).

## Development setup

Requirements: Node.js 22+ and Rust (stable). On Windows you also need the Visual Studio C++ build tools and WebView2.

```bash
npm install
npm run tauri dev     # the desktop app
npm run dev           # UI only, in a browser at http://localhost:1420
```

`npm run dev` runs against a mocked backend (`src/dev/mockTauri.ts`) and needs no Rust toolchain, so UI changes can be made and checked without compiling the native side.

## Tests

```bash
npm test                      # front end (Vitest)
npx tsc --noEmit              # type check
cd src-tauri && cargo test    # Rust readers and writers
```

CI runs all three on every push and pull request. Please add or update a test with a behavior change:

- Rust readers and writers have unit tests next to the code (`#[cfg(test)]`), plus a randomized edit-and-save test in `src-tauri/src/formats/edit_fuzz.rs`.
- TypeScript tests live next to the module as `*.test.ts`.
- Sample documents are in `test_file/`. Only add files you are allowed to redistribute, and record their source and license. Anything under `test_file/private/` is git-ignored; tests that need those files must skip when they are absent.

## Where things are

| Area | Location |
|---|---|
| HWP · HWPX · DOCX · XLSX · PDF reading and writing | `src-tauri/src/formats/` (Rust) |
| Document model shared with the UI | `src-tauri/src/model.rs`, `src-tauri/src/workbook.rs`, `src/types/` |
| HWP · Word viewer and editor | `src/component/viewer/flow/` |
| Excel viewer and editor, formula engine, VBA | `src/component/viewer/sheet/` |
| PowerPoint (read, edit, save, slide show) | `src/component/viewer/slide/` |
| PDF viewer and tools | `src/component/viewer/pdf/` |
| Legacy formats (DOC · XLS · PPT · HWP 3.0), HWP passwords | `src/lib/legacy/` |

Design notes for each format are in [`docs/`](docs/) (in Korean).

## Guidelines

- **Never lose what the app does not understand.** Writers keep the original file and rewrite only what was edited. A change to a writer must preserve untouched content as is; do not regenerate a whole part from the model when patching it is possible.
- **Check the result in the real application when you can.** A saved file that omnidoc can re-read is not proof that Hancom Office or Microsoft Office can open it. Say in the pull request what you verified and what you could not.
- **Keep changes focused.** One fix or feature per pull request, without unrelated refactoring or reformatting.
- **Third-party code and data.** Do not copy code from other projects unless its license is compatible with MIT distribution. If you port something, record the source and license in the file header, in the README's third-party notices, and in `src/legal/notices.ts` (shown in the app's About dialog).
- **HWP specification notice.** Files derived from Hancom's published HWP specification carry the notice required by that specification. Do not remove or reword it.
- Comments and commit messages may be in Korean or English. Write commit subjects that say what changed for the user.

## Pull requests

1. Fork the repository and create a branch from `main`.
2. Make the change, with tests.
3. Run the test commands above.
4. Open the pull request and fill in the template: what changed, how it was tested, and anything left unverified.

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
