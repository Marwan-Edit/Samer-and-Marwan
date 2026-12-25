# سامر ومروان (Samer and Marwan) — S 1.5.0

منصة عربية متكاملة وعالية الأداء لمعالجة وضغط وتحويل الفيديو عبر **FFmpeg** بأقصى سرعة واستقرار، مع واجهة زجاجية داكنة (RTL)، طابور مهام ذكي حسب أنوية المعالج، نظام تحديث مباشر من السيرفر، ومقارنة مباشرة قبل/بعد.

## المزايا الرئيسية
- **أوضاع FFmpeg الدقيقة:**
  - **الوضع الموصى به (60 فريم):** `libx265`, `-b:v 10M`, `-tag:v hvc1`, `BT.709`, `unsharp=3:3:0.4`, `-movflags +faststart`, `-write_tmcd 0`.
  - **وضع 120 فريم (الأساسي):** `libx264`, `ultrafast`, `CRF 22`, `BT.709`, `unsharp=3:3:0.3`.
  - **وضع 120 فريم مع تنعيم `tmix`:** `fps=120,tmix=frames=3:weights='1 2 1',unsharp=3:3:0.35`.
- **أدوات احترافية داخل الواجهة:** بيانات الفيديو قبل المعالجة، شريط تقدم حقيقي مع SSE وعداد ETA وزر إلغاء، مزامنة/كتم/إزاحة الصوت (`-itsoffset`)، قص سريع، إعدادات متقدمة قابلة للطي، معاينة قبل/بعد بالسلايدر وجنباً إلى جنب، سجل آخر التحويلات في الجلسة.
- **نظام التحديث المباشر من السيرفر:**
  - نقطة فحص حية: `GET /api/version` (أو `/version.json`).
  - لوحة/نقطة نشر محمية: `POST /api/admin/release` باستخدام `ADMIN_TOKEN` في `.env`.
  - عند توفر إصدار أعلى يتم مسح كاش `Service Worker` وإعادة تحميل الواجهة بأحدث نسخة فوراً.
  - عند عدم توفر تحديث تظهر رسالة: **"لا يوجد تحديث حالياً، تواصل معنا"** مع أزرار واتساب.
- **معمارية سيرفر قوية:** طابور مهام متوازي مضبوط حسب أنوية المعالج، تمرير `-threads` تلقائياً، كشف التسريع العتادي مع سقوط آمن لـ `libx264`/`libx265`، أسماء ملفات UUID، فحص `ffprobe`، وتنظيف تلقائي للملفات المؤقتة.

---

## التشغيل المحلي السريع

### 1) المتطلبات
- Node.js 18+ (يُوصى بـ 22)
- FFmpeg و FFprobe مثبّتان في النظام (`sudo apt-get install -y ffmpeg`)

### 2) التثبيت والتشغيل
```bash
cp .env.example .env
# عدّل ADMIN_TOKEN إلى مفتاح سري قوي
npm install
npm start
```
افتح المتصفح على: `http://localhost:3000`

---

## النشر عبر Docker (موصى به للإنتاج)
```bash
cp .env.example .env
# غيّر ADMIN_TOKEN في ملف .env
docker compose up -d --build
```
يمكنك فحص صحة السيرفر عبر:
```bash
curl http://localhost:3000/api/health
```

---

## نشر المشروع للحصول على رابط مباشر HTTPS
### الخيار 1: Railway / Render / Fly.io (يدعم Dockerfile مباشرة)
1. ارفع هذا المجلد إلى مستودع GitHub خاص أو عام.
2. اختر **Deploy from GitHub Repo** واختر النشر عبر **Dockerfile**.
3. أضف متغيرات البيئة التالية من لوحة التحكم:
   - `NODE_ENV=production`
   - `PORT=3000`
   - `ADMIN_TOKEN=مفتاحك_السري_القوي`
   - `MAX_FILE_SIZE_MB=500`
   - `TEMP_TTL_MINUTES=45`
   - `HW_ACCEL=auto`
4. ستحصل فوراً على رابط مباشر `https://...` جاهز للاستخدام والمشاركة.

### الخيار 2: VPS (Ubuntu + Nginx + SSL)
1. شغّل `docker compose up -d --build`.
2. وجّه Nginx أو Caddy كـ Reverse Proxy إلى `http://127.0.0.1:3000` مع زيادة حجم الرفع:
   ```nginx
   client_max_body_size 550M;
   proxy_read_timeout 1800s;
   proxy_buffering off; # مهم لتدفق SSE المباشر
   ```

---

## نشر تحديث جديد عبر API (زر "تحديث" في الموقع)
```bash
curl -X POST https://your-domain.com/api/admin/release \
  -H "Content-Type: application/json" \
  -H "x-admin-token: YOUR_ADMIN_TOKEN" \
  -d '{
    "latestVersion": "S 1.5.1",
    "forceReload": true,
    "changelog": [
      "تحسين سرعة معالجة 120 فريم بنسبة 20%",
      "تحسين استقرار مزامنة الصوت"
    ]
  }'
```
أو مباشرة من زر **"تحديث"** داخل الموقع → **"إدارة ونشر تحديث جديد (للمدير فقط)"**.

---

## التواصل والحقوق
- واتساب: [+96407519350835](https://wa.me/9647519350835) | [واتساب إضافي](https://wa.me/201060683645?s=t)
- تيك توك: [@3d.samer](https://www.tiktok.com/@3d.samer) | [@marwan22kanig](https://www.tiktok.com/@marwan22kanig?_r=1&_t=ZS-9CWWAbyJvwT)
- جميع الحقوق محفوظة لـ **سامر ومروان © 2026**.
