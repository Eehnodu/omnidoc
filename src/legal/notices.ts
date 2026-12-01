/**
 * 배포본 (앱) 안에 실어야 하는 서드파티 고지 — 빌드하면 소스 주석이 빠지므로 여기 글로 둔다.
 * 앱 정보 창 (상태 표시줄의 버전을 누름) 의 '라이선스 전문' 에서 보인다.
 * (MIT 는 저작권 줄 + 허락 문구를 사본에 함께 실으라고 하고, MPL 2.0 은 실행 형태를 배포할 때 소스를 받을 곳을 알리라고 한다 —
 *  법률 검토가 아닌 조항 읽기, 2026-12-01 검토 지적)
 */

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

export interface Notice {
  name: string;
  use: string;
  text: string;
}

export const NOTICES: Notice[] = [
  {
    name: "rhwp — rhwp-password-crypto",
    use: "한글 97 문서 암호 풀기 (src/lib/legacy/hwp3.ts) — https://github.com/edwardkim/rhwp",
    text: `MIT License\n\nCopyright (c) 2025-2026 Edward Kim\n\n${MIT}`,
  },
  {
    name: "LibreOffice hwpfilter",
    use: "한글 97 기호 · 옛한글 문자 변환 표 (src/lib/legacy/hwp3code.ts — 그 파일은 MPL 2.0 을 따른다). 원본: https://github.com/LibreOffice/core/tree/master/hwpfilter/source (hcode.cxx · hbox.cxx). 이 앱에 든 그 파일의 소스는 아래 '한글 97 문자 표 소스 보기' 로 볼 수 있다",
    text:
      "This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at http://mozilla.org/MPL/2.0/.\n\n" +
      "This file incorporates work covered by the following license notice:\n\n" +
      "  Licensed to the Apache Software Foundation (ASF) under one or more contributor license agreements. See the NOTICE file distributed with this work for additional information regarding copyright ownership. The ASF licenses this file to you under the Apache License, Version 2.0 (the \"License\"); you may not use this file except in compliance with the License. You may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0 .",
  },
  {
    name: "kordoc",
    use: "LibreOffice hcode.cxx 의 일부 한글 97 문자 대응 (원본 주석에 출처로 적힘) — https://github.com/chrisryugj/kordoc",
    text: `MIT License\n\nCopyright (c) 2026 chrisryugj\n\n${MIT}`,
  },
  {
    name: "pdf.js (pdfjs-dist)",
    use: "PDF 화면 — https://github.com/mozilla/pdf.js",
    text: "Licensed under the Apache License, Version 2.0 (the \"License\"); you may not use this file except in compliance with the License. You may obtain a copy of the License at http://www.apache.org/licenses/LICENSE-2.0",
  },
  {
    name: "KTUG 한양 PUA 변환표",
    use: "옛한글 변환",
    text: "공개 도메인 (Public Domain)",
  },
];
