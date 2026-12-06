@echo off
rem 이 파일이 하는 일: Node.js 버전을 확인하고 로컬 백업 복원 명령을 실행합니다.
chcp 65001 >nul
rem 서버를 먼저 끈 뒤 명령 프롬프트에서 --help로 사용법을 확인하세요.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.13.0 이상을 설치한 뒤 다시 실행하세요.
  exit /b 1
)
node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22 || (a===22 && b>=13) ? 0 : 1)"
if errorlevel 1 (
  echo Node.js 22.13.0 이상이 필요합니다.
  exit /b 1
)
node --disable-warning=ExperimentalWarning "%~dp0scripts\restore-backup.js" %*
exit /b %errorlevel%
