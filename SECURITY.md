# Security Policy

omnidoc opens documents that often come from untrusted sources, so parsing bugs are taken seriously.

## Supported versions

Security fixes are released for the latest version only. The app updates itself (0.2.1 and later), so please make sure you are on the [latest release](https://github.com/Eehnodu/omnidoc/releases/latest) before reporting.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub: [Report a vulnerability](https://github.com/Eehnodu/omnidoc/security/advisories/new) (the **Security** tab of this repository → **Report a vulnerability**). Reports in Korean or English are both fine.

Include, as far as you can:

- the omnidoc version and your operating system
- what an attacker could do, and under what conditions
- steps to reproduce, ideally with a minimal sample file (do not include other people's personal data)

This project is maintained by one person in their spare time, so a reply may take a few days. Please allow time for a fixed release before disclosing publicly. Reporters are credited in the release notes if they wish.

## What is in scope

- Memory safety problems, crashes, hangs or excessive resource use triggered by opening or saving a crafted document
- Reading or writing files outside the ones the user chose (path traversal in ZIP-based formats, temporary files)
- The built-in VBA interpreter running anything that reaches the file system, the network or other programs
- Script or markup injection from document content into the app's web view
- Bypassing the signature check of the in-app updater
- Weaknesses in PDF encryption or redaction as written by omnidoc (for example, redacted content that can be recovered)

## What is not in scope

- Weaknesses of the document formats themselves, such as the legacy HWP and Office password schemes. omnidoc can open such files but does not claim they are secure
- Installer warnings on Windows (SmartScreen) and macOS (Gatekeeper). The builds are not signed with a paid code-signing certificate, which is stated in the README
- Problems that require an attacker to already control the user's account or machine
