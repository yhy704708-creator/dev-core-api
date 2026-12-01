# Dev Core API

باك إند منصة المطورين على Cloudflare Workers. بيقدّم تسجيل التطبيقات، ومصادقة OAuth 2.0 مع PKCE لصالح "تسجيل الدخول باستخدام Core"، ونقاط استخدام لكل تطبيق.

## التشغيل محليًا

```bash
npm install
npm run db:local     # ينشئ الجداول في D1 المحلي
npm run dev          # wrangler dev
curl http://localhost:8787/health
```

## النشر

1. اعمل D1: `npx wrangler d1 create dev-core` وحط الـ id في `wrangler.jsonc`.
2. حدّد الأسرار: `npx wrangler secret put DEV_API_TOKEN` و`CORE_ACCOUNT_AUTHORIZE` و`CORE_ACCOUNT_USERINFO`.
3. انشر: `npm run deploy`.
4. اربط الريبو بـ Cloudflare Workers: Workers & Pages → Create → Connect to Git → اختار الريبو ده. بعد كده كل push على `main` ينشر تلقائيًا.

## المسارات

| Method | Path | الوظيفة |
|---|---|---|
| GET | `/health` | حالة الخدمة وهل D1 موصول |
| GET | `/v1/apps` | تطبيقات صاحب الحساب |
| POST | `/v1/apps` | إنشاء تطبيق (يرجّع السر مرة واحدة) |
| GET | `/v1/apps/:id` | تفاصيل تطبيق |
| DELETE | `/v1/apps/:id` | حذف تطبيق |
| POST | `/v1/apps/:id/rotate` | تجديد السر |
| GET | `/v1/oauth/authorize` | يتحقق ويمرّر لـ Core Account |
| POST | `/v1/oauth/token` | تبديل الكود بتوكن |
| GET | `/v1/oauth/userinfo` | بيانات المستخدم من Core Account |
| GET | `/.well-known/openid-configuration` | بيانات الاكتشاف |
| GET | `/sdk/core.js` | SDK المتصفح |

## الأمان

- السر يُخزَّن كـ SHA-256 ومش بيرجع تاني بعد الإنشاء.
- PKCE إجباري بـ S256، والكود صالح 5 دقايق ومرة واحدة.
- الـ redirect URIs محصورة في https ومقارنة حرفية.
- CORS مقفول على `ALLOWED_ORIGINS` فقط.
- `DEV_API_TOKEN` مؤقت لحد ما Core Account يبدأ يصدر جلسات حقيقية.

## الخطوة الجاية

- استبدال `requireAdmin` بفحص جلسة Core Account.
- تخزين التوكنات في Core Account نفسه، والوركر يبقى وسيط فقط.
- حدود استخدام لكل تطبيق في جدول `usage`.
