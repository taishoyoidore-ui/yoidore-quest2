@echo off
cd /d "%~dp0"
echo ========================================================
echo  大正酔いどれクエスト - ローカルWebサーバー起動
echo ========================================================
echo.
echo ブラウザで以下のURLを開いてください:
echo   [参加者アプリ]   http://localhost:8080/index.html
echo   [管理画面]       http://localhost:8080/admin.html
echo.
echo 終了する場合は、この画面で Ctrl + C を押してください。
echo ========================================================
python -m http.server 8080
pause
