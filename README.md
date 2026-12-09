# Core Stream — Backend

خدمة الخلفية لمنصة **Core Stream**: ترفع فيها ملفاتك وفيديوهاتك وترجّعلك روابط ثابتة للتضمين أو التشغيل أو التحميل، مبنية على تكامل مع Google (Drive / YouTube / Sheets) وحساب Core Account.

Cloudflare Worker + D1 + KV، بنفس نمط `core-engine` و `core-account`.

## الحالة

- منشور وشغّال: https://dev-core-api.devcore228.workers.dev
- فحص سريع: https://dev-core-api.devcore228.workers.dev/health
- D1: `core-stream` — KV: `core-stream-kv`
- مهمة مجدولة: كل 5 ساعات (`0 */5 * * *`)

## 1. تسجيل الدخول

- المستخدم ينشئ حساب أو يسجّل دخول **بحساب Core Account** (OAuth authorization code).
- الجلسة بترجع كـ Bearer token، والواجهة بتحفظه — مفيش كوكيز.

## 2. صلاحيات Google

| الصلاحية | الاستخدام |
|---|---|
| `openid email profile` | التعريف بالحساب |
| `youtube.upload` + `youtube.readonly` | رفع الفيديوهات على القناة وإدارتها |
| `drive.file` | إدارة الملفات اللي رفعناها |
| `spreadsheets` | قراءة وكتابة الشيتات |

التوكنز متخزنة مشفّرة (AES-GCM، مفتاح `TOKEN_KEY`) والـ refresh بيحصل تلقائيًا.

## 3. التطبيقات (Apps)

كل تطبيق له مفتاح API خاص، بيتعرض **مرة واحدة** وقت الإنشاء، والمخزّن هو الـ hash بس.

## 4. الرفع والمخرجات

- فيديو → يترفع على YouTube كـ `unlisted`.
- PDF / صورة / حزمة → تترفع على Drive في مجلد `Core Stream`.
- أشكال الرد: `embed` (كود iframe) / `player` (مشغل خاص) / `direct` (رابط مباشر ثابت) / `all`.

## 5. الرابط المباشر

- بنقرأ الفيديو من YouTube player API ونرجّع رابط تشغيل مباشر.
- الرابط ده صلاحيته ~6 ساعات، فالمهمة المجدولة كل 5 ساعات بتجدده.
- المستخدم بياخد رابط Core Stream ثابت (`/l/<token>`) بيعمل 302 للرابط الشغّال لحظتها.
- لو YouTube طلب تحقق بشري، المشغل بيعرض الفيديو من الـ embed الرسمي بدل ما الصفحة تبوظ.

## 6. الـ API

```
GET    /health
GET    /v1/auth/login            -> 302 إلى Core Account
GET    /v1/auth/callback         -> جلسة، وبترجع للواجهة بالتوكن
POST   /v1/auth/session          { token }
GET    /v1/auth/me
POST   /v1/auth/logout

GET    /v1/google/connect        -> 302 إلى شاشة موافقة Google
GET    /v1/google/callback
GET    /v1/google/status
DELETE /v1/google

GET    /v1/apps
POST   /v1/apps                  { name } -> المفتاح مرة واحدة
POST   /v1/apps/:id/rotate
DELETE /v1/apps/:id

POST   /v1/upload                multipart: file, modes, title
POST   /v1/api/upload            نفس الشيء بـ X-Api-Key

GET    /v1/items
GET    /v1/items/:id
DELETE /v1/items/:id             يحذف من المصدر كمان

GET    /v1/links/:token          بيانات الرابط + كود التضمين

GET    /l/:token                 رابط مباشر/تحميل ثابت
GET    /p/:token                 صفحة المشغل
GET    /e/:token                 نفس المشغل للتضمين
```

## 7. الأسرار المطلوبة

```bash
wrangler secret put TOKEN_KEY                  # موجود
wrangler secret put GOOGLE_CLIENT_ID
wrangler secret put GOOGLE_CLIENT_SECRET
wrangler secret put CORE_ACCOUNT_CLIENT_SECRET
```

Redirect URIs المسجّلة عند مقدم الخدمة:

```
https://dev-core-api.devcore228.workers.dev/v1/auth/callback     (Core Account)
https://dev-core-api.devcore228.workers.dev/v1/google/callback   (Google)
```

## 8. التشغيل محليًا

```bash
npm install
npm run db:local
npm run dev
```

## البنية

```
src/
  index.js            راوتر الـ Worker + المهمة المجدولة
  lib/http.js         ردود و CORS
  lib/store.js        ids, tokens, hashing
  lib/crypto.js       تشفير توكنز Google
  lib/auth.js         جلسات + مفاتيح API
  lib/core-account.js تسجيل الدخول
  lib/google.js       Drive / YouTube / Sheets
  lib/ytdl.js         حل الرابط المباشر
  routes/*.js         المسارات
schema.sql            D1
```
