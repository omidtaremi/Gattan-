# راهنمای نصب و راه‌اندازی کامل سامانه جامع گاتان روی سرور Ubuntu 24 (بدون محیط ابری)

این راهنما برای اجرای ۱۰۰٪ اختصاصی سایت و پایگاه داده **PostgreSQL** روی سرور مجازی **Ubuntu 24.04 LTS** شما طراحی شده است.

---

## روش اول: نصب خودکار با اسکریپت آماده

1. فایل‌های پروژه را روی سرور Ubuntu 24 آپلود یا کلون کنید (مثلاً در مسیر `/opt/gatan`).
2. وارد پوشه پروژه شوید و اسکریپت نصب را اجرا کنید:

```bash
cd /opt/gatan
sudo bash scripts/setup-ubuntu24-postgres.sh
```

این اسکریپت به صورت خودکار موارد زیر را انجام می‌دهد:
- نصب و فعال‌سازی **PostgreSQL** با رمزنگاری استاندارد `UTF-8`
- ساخت کاربر اختصاصی دیتابیس و پایگاه داده `gatan_db` با رمز عبور تصادفی امن
- اجرای فایل `db/schema.sql` جهت ایجاد جداول کاربران، نشست‌ها، داده‌های مشترک و گزارش فعالیت‌ها
- نصب **Node.js 22 LTS** و **PM2**
- ساخت فایل `.env` و بیلد نهایی پروژه (`npm run build`)
- پیکربندی **Nginx** به عنوان Reverse Proxy با پشتیبانی از آپلودهای سنگین تا `150MB`

---

## روش دوم: اجرای مرحله‌به‌مرحله دستی

### ۱) نصب PostgreSQL و ساخت دیتابیس
```bash
sudo apt update
sudo apt install -y postgresql postgresql-contrib
sudo systemctl enable --now postgresql

sudo -u postgres psql -c "CREATE USER gatan_user WITH PASSWORD 'YOUR_STRONG_PASSWORD';"
sudo -u postgres createdb -O gatan_user -E UTF8 -T template0 gatan_db
```

### ۲) نصب Node.js 22 و وابستگی‌ها
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
cd /opt/gatan
npm install
```

### ۳) تنظیم فایل `.env`
فایل `.env.example` را به `.env` کپی کرده و مقادیر دیتابیس خود را وارد کنید:
```bash
cp .env.example .env
nano .env
```
مقدار `DATABASE_URL` را به شکل زیر تنظیم نمایید:
```env
APP_ENV=production
PORT=3000
DATABASE_URL="postgresql://gatan_user:YOUR_STRONG_PASSWORD@127.0.0.1:5432/gatan_db"
AUTH_SECRET="یک-رشته-تصادفی-طولانی-امنیتی"
```

### ۴) بیلد و اجرای دائمی سایت با PM2
```bash
npm run build
sudo npm install -g pm2
NODE_ENV=production pm2 start npm --name gatan-app -- start
pm2 save
pm2 startup
```

### ۵) تنظیم Nginx و فایروال
```bash
sudo apt install -y nginx
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable
```
در فایل تنظیمات سایت Nginx (`/etc/nginx/sites-available/gatan`) تنظیمات زیر را جهت پشتیبانی کامل از همگام‌سازی آنی (**SSE**)، فایل‌های تصاویر آپلودشده (`/uploads`) و بکاپ‌های حجیم قرار دهید:

```nginx
server {
    listen 80;
    server_name your-domain.ir;
    client_max_body_size 150M;

    # همگام‌سازی آنی چندکاربره (SSE) — بدون بافرینگ Nginx
    location = /api/db/events {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_buffering off;
        proxy_cache off;
        chunked_transfer_encoding off;
        proxy_read_timeout 86400s;
    }

    # تصاویر محصولات و منوی دیجیتال (خارج‌شده از دیتابیس با کش مرورگر)
    location /uploads/ {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        expires 30d;
        add_header Cache-Control "public, max-age=2592000, immutable";
    }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 120s;
    }
}
```

> **نکته PWA و کار آفلاین:** برای فعال شدن نصب اپلیکیشن روی موبایل (PWA) و کش کامل فایل‌ها هنگام قطع اینترنت، گواهی **HTTPS** را با Certbot فعال نمایید (`sudo certbot --nginx -d your-domain.ir`).

---

## ورود اولیه و انتقال داده‌های قبلی به PostgreSQL
1. پس از باز کردن سایت، با کاربر پیش‌فرض **`admin`** و رمز عبور **`123`** وارد شوید.
2. بلافاصله از بخش **«دیتابیس، کاربران و PostgreSQL»** رمز عبور کاربر `admin` و سایر کاربران را تغییر دهید و برای حسابدار، انباردار یا سایر همکاران حساب کاربری با دسترسی دلخواه (تا سطح زیرمنوها) ایجاد نمایید.
3. اگر از قبل اطلاعاتی در مرورگر خود یا در فایل اکسل پشتیبان داشتید:
   - با زدن دکمه **«ارسال / جایگزینی کل داده‌های فعلی در PostgreSQL»** (یا دکمه بنر آبی بالای صفحه) تمام اطلاعات مرورگر را به دیتابیس مشترک سرور منتقل کنید، یا از بخش **«پشتیبان اکسل»** فایل `.xlsx` خود را بازیابی نمایید.
4. از این لحظه تمامی کاربران روی دستگاه‌های مختلف به صورت آنی (SSE) به داده‌های مشترک PostgreSQL متصل هستند و در صورت قطعی موقت اینترنت، تغییرات در صف آفلاین مرورگر ذخیره و پس از اتصال مجدد به‌طور خودکار ادغام می‌شوند.

---

## راه‌اندازی فروشگاه آنلاین (`/shop`)، درگاه پرداخت ایران و پیامک
1. **جداول دیتابیس:** جداول رابطه‌ای فروشگاه آنلاین، موجودی روزانه، تراکنش‌های پرداخت، CRM و پیامک (`online_*`, `payment_gateway_configs`, `crm_*`, `sms_*`) به‌صورت خودکار و سازگار (`CREATE TABLE IF NOT EXISTS`) هنگام استارت سرور روی دیتابیس هر شعبه ایجاد می‌شوند (نسخه کامل SQL نیز در `db/schema.sql` موجود است).
2. **دامنه HTTPS برای بازگشت از درگاه بانکی:** در فایل `.env` مقدار `ONLINE_STORE_PUBLIC_URL` را برابر دامنه HTTPS واقعی خود قرار دهید (مثلاً `https://shop.gatan.ir`). درگاه‌های پرداخت ایران (زرین‌پال و آیدی‌پی) به آدرس بازگشت معتبر HTTPS روی دامنه تاییدشده نیاز دارند.
3. **تنظیم کلیدهای درگاه پرداخت و پنل پیامک:**
   - تمامی درگاه‌های پرداخت (زرین‌پال v4، آیدی‌پی v1.1) و سرویس‌های پیامک (کاوه‌نگار، ملی‌پیامک) به‌صورت پیش‌فرض **غیرفعال** هستند تا زمانی که کلیدهای واقعی در `.env` یا بخش تنظیمات ERP وارد و ذخیره شوند.
   - برای امنیت بیشتر توصیه می‌شود کلیدهای اصلی را در `.env` سرور تنظیم کنید (الگوی کامل در `.env.example` آمده است) یا از بخش **«فروشگاه آنلاین ← درگاه‌های پرداخت»** و **«مشتریان ← پنل مدیریت پیامک»** مقداردهی نمایید.
4. **چاپ خودکار فیش سفارش آنلاین:** فیش مشتری و فیش آشپزخانه/کارگاه از همان صف چاپ موجود سامانه (`/api/print-jobs`) استفاده می‌کنند؛ نیازی به سرویس چاپ جداگانه نیست.
5. **مسیرهای عمومی برای مشتریان:**
   - فروشگاه آنلاین شعبه پیش‌فرض: `https://your-domain.ir/shop`
   - فروشگاه آنلاین شعبه اختصاصی: `https://your-domain.ir/shop/<branch-slug>`
   - پیگیری سفارش آنلاین: `https://your-domain.ir/shop/track`

