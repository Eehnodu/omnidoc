# 릴리스 만들기

`v*` 태그를 올리면 GitHub Actions (`.github/workflows/release.yml`) 가 Windows · macOS (Apple 실리콘 · 인텔) 설치 파일을 만들어 릴리스에 올립니다.

## 순서

1. 버전을 세 곳에서 같이 올립니다: `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`
2. [CHANGELOG.md](../CHANGELOG.md) 에 바뀐 내용을 적습니다. 릴리스 설명 (설치 안내) 은 `.github/release-notes.md` 입니다
3. 커밋하고 `vX.Y.Z` 태그를 올립니다

```bash
git tag vX.Y.Z
git push origin main vX.Y.Z
```

워크플로는 이렇게 돕니다.

1. 초안 릴리스를 한 번 만든다 (세 빌드가 저마다 만들면 릴리스가 여럿 생길 수 있어서)
2. 세 빌드가 설치 파일과 서명 (`.sig`) 을 그 초안에 올린다
3. 셋이 모두 성공하면 앱 안 업데이트용 `latest.json` 을 한 번에 만들고 릴리스를 공개한다

빌드가 하나라도 실패하면 릴리스는 초안으로 남고, 설치된 앱은 그 판을 받지 않습니다.

## 앱 안 업데이트 (0.2.1 부터)

- 앱은 켜고 몇 초 뒤 최신 릴리스의 `latest.json` 을 확인합니다 (`src-tauri/tauri.conf.json` 의 `plugins.updater.endpoints`)
- 업데이트 파일은 서명을 확인한 뒤에만 설치됩니다. 공개 키는 `plugins.updater.pubkey`, 비밀 키는 저장소 비밀값 `TAURI_SIGNING_PRIVATE_KEY` 입니다
- **비밀 키를 잃으면 이미 설치된 앱에 업데이트를 보낼 수 없습니다.** 새 키로 바꾼 판은 사용자가 다시 직접 설치해야 하므로, 키는 저장소 밖 안전한 곳에 따로 보관합니다
- 포크해서 자기 판을 배포하려면 `npx tauri signer generate` 로 새 키를 만들어 공개 키와 `endpoints` 를 바꿉니다

## 아이콘

원본은 `src-tauri/icons/source.png` (1024px, 바깥 투명) 입니다. 바꾸면 `npx tauri icon src-tauri/icons/source.png` 로 모든 크기를 다시 만들고, 이 명령이 함께 만드는 `android/` · `ios/` 폴더는 지웁니다. 툴바 로고는 `64x64.png` 를 그대로 씁니다.

## macOS 서명

Apple 개발자 인증서 없이 임시 서명 (`signingIdentity: "-"`) 으로 만듭니다. 그래서 사용자는 처음 한 번 `xattr -cr /Applications/omnidoc.app` 를 실행해야 합니다.
