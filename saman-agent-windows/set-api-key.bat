@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ==================================================================
echo   ثبت امن کلید API عامل ویندوزی Saman (با DPAPI در همین پوشه)
echo ==================================================================
node -e "import('./dpapi.mjs').then(async ({saveEncryptedSamanSecrets})=>{const fs=await import('node:fs');const rl=(await import('node:readline/promises')).createInterface({input:process.stdin,output:process.stdout});try{let inst='';if(fs.existsSync('./config.json')){inst=JSON.parse(fs.readFileSync('./config.json','utf8').replace(/^\uFEFF/,'')).installationId||'';}const key=(await rl.question('کلید API جدید دریافت‌شده از ERP را وارد کنید: ')).trim();if(!key)throw new Error('کلید API خالی است.');saveEncryptedSamanSecrets(process.cwd(),{installationId:inst,erpApiKey:key},'LocalMachine');console.log('✅ کلید API با موفقیت با Windows DPAPI در secrets.dpapi.json ذخیره شد.');}finally{rl.close();}}).catch(e=>{console.error('❌ خطا:',e.message);process.exit(1);});"
echo.
pause
