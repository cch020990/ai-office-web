/* AI 비서실 대시보드 설정
 *
 * GitHub Pages에 올리기 전에 아래 두 값만 채우면 됩니다.
 * 여기에는 절대 비밀값(공용 키·비밀번호)을 넣지 마세요.
 * 공용 키(RELAY_SHARED_KEY)는 Render 환경변수와 볼트에만 있습니다.
 */
window.AI_OFFICE_CONFIG = {
  // Google Cloud Console > APIs & Services > Credentials 의 OAuth 클라이언트 ID
  // (Render의 GOOGLE_CLIENT_ID와 같은 값)
  GOOGLE_CLIENT_ID: "YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com",

  // Render에 배포한 릴레이 서비스 주소 (끝에 / 없이)
  RELAY_URL: "https://YOUR-RELAY.onrender.com"
};
