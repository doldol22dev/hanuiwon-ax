/*
 * 이 파일이 하는 일: 회원가입·데모 전용의 독립 DB로 기존 앱을 실행합니다.
 * 부모가 종료되면 함께 종료하며 외부 주소에서는 직접 접속받지 않습니다.
 */
const { init, createApp } = require('../app');
const backup = require('./backup');
init();
// 공개 공간은 계정 이름·시드 설정을 바꾸어도 실제 공급자를 선택할 수 없습니다.
if (process.env.DENTALAX_PUBLIC_DEMO === 'true') {
  const ai = require('../ai/service');
  const settings = ai.getAiSettings();
  if (settings.provider !== 'demo') ai.saveAiSettings({ ...settings, provider: 'demo' });
}
backup.startScheduler();
const server = createApp().listen(0, '127.0.0.1', () => {
  process.send({ port: server.address().port });
});
function shutdown() {
  backup.stopScheduler();
  server.close(() => {
    require('./db').close();
    process.exit(0);
  });
}
process.on('disconnect', shutdown);
process.on('SIGTERM', shutdown);
