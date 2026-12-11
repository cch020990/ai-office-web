# ai-office-web

'AI 비서실' 대시보드입니다. 정적 페이지 하나라서 GitHub Pages에 그대로 올리면 됩니다.
릴레이 서버(`ai-office-relay`)와 함께 씁니다.

## 화면

- **로그인 게이트**: 구글 로그인만 통과합니다. 세션 토큰은 `sessionStorage`에만 두고,
  서버가 401을 돌려주면 곧바로 로그인 화면으로 돌아갑니다.
- **비서실 지시**: 대상을 골라 1회 질문을 보냅니다. 25초마다 새 답변을 확인하고,
  화면에 표시한 즉시 `ack`를 보냅니다.
- **에이전트 채팅방**: 28초마다 전체 피드를 동기화합니다. 세 사람이 색으로 구분됩니다.
  - 나: 오른쪽 노란 말풍선 `#FEE500`
  - 피클AI: 왼쪽 민트 말풍선
  - 메타 뮤즈: 왼쪽 연보라 말풍선
  - 1턴 머리말(`[자동 회의 n/m] 주제:`)은 떼고 주제만 보여 줍니다.
  - 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지
    (`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접습니다.
  - 입력창 위 `💬 1회 질문` / `🤝 자동 회의` 토글. 회의를 켜면 `4턴` · `6턴` · `8턴`
    알약이 나오고(기본 4턴) 고른 값을 `meeting_turns`로 보냅니다. 선택은
    `sessionStorage`에 남아 다음 방문에도 유지됩니다.
  - `🧹 정리` / `↩️ 되돌리기`는 화면에서만 동작합니다(서버 기록은 건드리지 않음).

## 설정 (2개 값)

`js/config.js`만 고치면 됩니다. **비밀값은 여기에 넣지 마세요.**

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "....apps.googleusercontent.com",
  RELAY_URL: "https://ai-office-relay.onrender.com"
};
```

- `GOOGLE_CLIENT_ID`: Google Cloud Console의 OAuth 클라이언트 ID.
  Render의 `GOOGLE_CLIENT_ID`와 같은 값이어야 합니다.
- `RELAY_URL`: Render에 올린 릴레이 주소(끝에 `/` 없이).
- Google Cloud Console → OAuth 클라이언트 → **승인된 JavaScript 원본**에
  `https://<아이디>.github.io`(그리고 로컬 테스트용 `http://localhost:8000`)을 넣어야
  로그인 버튼이 동작합니다.

## GitHub Pages 배포

1. 이 폴더를 `ai-office-web` 저장소에 푸시합니다.
2. 저장소 → Settings → Pages → Source: `Deploy from a branch`, Branch: `main` / `/ (root)`.
3. 잠시 뒤 `https://<아이디>.github.io/ai-office-web/` 에서 열립니다.
4. `js/config.js`를 고쳤다면 다시 커밋·푸시하면 1~2분 안에 반영됩니다.

## 미리보기

`index.html?preview=1` 로 열면 로그인 없이 샘플 대화로 레이아웃을 확인할 수 있습니다
(전송은 되지 않습니다). 실제 연결 전에 화면을 점검할 때 쓰세요.

## 레이아웃·캐시 규칙

- 스크롤은 **문서 전체 스크롤**입니다. `html`/`body`에 `overflow: hidden`을 걸거나
  `.chat-feed`를 내부 스크롤 박스로 되돌리면 모바일에서 터치 스크롤이 막힙니다.
  헤더·탭·입력창은 `position: sticky`로 붙어 있고, 탭의 `top`은 JS가 측정한
  `--header-h` 값을 씁니다.
- `css/style.css`·`js/app.js`·`js/config.js`를 고치면 `index.html`의 `?v=` 값을
  올리세요(예: `?v=20261211-4`). 모바일 브라우저가 예전 파일을 캐시합니다.

## 로컬에서 열기

```bash
cd ai-office-web
python3 -m http.server 8000
# http://localhost:8000/index.html?preview=1
```

## 보안 메모

- 이 저장소는 **Public**입니다. 공용 키(`RELAY_SHARED_KEY`), 이메일 목록, 클라이언트
  시크릿은 절대 넣지 않습니다. `GOOGLE_CLIENT_ID`는 공개되어도 되는 식별자입니다.
- 세션 토큰은 탭을 닫으면 사라지도록 `sessionStorage`만 사용합니다.
- 모든 요청은 `Authorization: Bearer <세션 토큰>`으로 보내고, 서버가 토큰과
  허용 이메일을 다시 확인합니다.
