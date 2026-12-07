راهنمای سریع نصب عامل ویندوزی حسابداری Saman (.sda)
====================================================

1. پیش‌نیازها:
   - Node.js نسخه 18 یا بالاتر روی سیستم ویندوز.
   - Microsoft Access Database Engine (ACE OLEDB 12.0 یا 16.0) متناسب با معماری PowerShell (64 بیتی یا 32 بیتی).
   - اگر فقط درایور 32-bit دارید، در config.json مقدار powershellExe را به مسیر زیر تغییر دهید:
     C:\\Windows\\SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe

2. تنظیمات:
   - فایل config.example.json را به config.json کپی کرده و مسیر فایل .sda (مثلاً C:\Saman\Data\Gattan.sda)،
     آدرس HTTPS سرور ERP و installationId دریافتی از ERP را وارد کنید.
   - هرگز کلید API را داخل config.json ننویسید!

3. ثبت کلید API با DPAPI:
   - فایل set-api-key.bat را با دسترسی Administrator اجرا کرده و کلید API را وارد کنید.

4. آزمایش اتصال فقط‌خواندنی:
   - فایل test-connection.bat را اجرا کنید تا خوانش فقط‌خواندنی .sda و ارتباط HTTPS با ERP بررسی شود.
   - توجه: عامل هیچ تغییری روی فایل .sda نمی‌دهد، آن را تغییر نام نمی‌دهد و فقط ستون‌های مجاز را می‌خواند.

5. نصب به عنوان سرویس خودکار ویندوز:
   - روی install-service.bat راست‌کلیک کرده و Run as Administrator بزنید.
   - سپس در ERP بخش «مدیریت اطلاعات Saman» شعبه و دوره مالی را تأیید کنید تا دریافت آغاز شود.
