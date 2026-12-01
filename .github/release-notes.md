## 설치
- **Windows**: `omnidoc_*_x64-setup.exe` 를 내려받아 실행
- **macOS (Apple 실리콘 M1~)**: `omnidoc_*_aarch64.dmg`
- **macOS (인텔)**: `omnidoc_*_x64.dmg`

0.2.1 부터는 앱 위쪽 오른편의 업데이트 버튼으로 새 버전을 받을 수 있습니다. 0.2.0 이하를 쓰고 있으면 이번 한 번만 직접 내려받아 설치하세요.

macOS 는 Apple 개발자 인증서로 서명하지 않은 앱이라 처음 열 때 막힐 수 있습니다.
dmg 에서 omnidoc 을 응용 프로그램 폴더로 끌어 넣은 뒤, 터미널에서 한 번 실행하세요:
```
xattr -cr /Applications/omnidoc.app
```
그다음부터는 그냥 열립니다. (또는 Finder 에서 앱을 우클릭 › 열기)
