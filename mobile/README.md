# 휴대폰 앱 (APK)

`docs/` 의 휴대폰 화면을 안드로이드 앱으로 감싼 것. GitHub Actions(`.github/workflows/build.yml` 의 apk 작업)가
새 버전마다 `Calendar.apk` 를 만들어 릴리스에 붙인다. `res/` 는 앱 아이콘.

## 서명 키

서명 키는 저장소에 넣지 않는다.

- 저장소 Settings → Secrets and variables → Actions 에 아래 두 비밀이 있으면 그 키로 서명한다
  (항상 같은 키라서 휴대폰에서 지우지 않고 새 APK 로 덮어 설치된다).
  - `ANDROID_KEYSTORE_B64` : 키 파일(.jks)을 base64 로 바꾼 글자
  - `ANDROID_KEYSTORE_PASSWORD` : 키 비밀번호 (별칭은 `calendar`)
- 없으면 빌드할 때마다 임시 키를 새로 만들어 서명한다. 이 경우 새 버전을 설치하려면 앱을 지우고 다시 설치해야 한다
  (일정은 PC 와 동기화돼 있으면 다시 연결하면 돌아온다).
