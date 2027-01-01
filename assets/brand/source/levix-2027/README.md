# حركات Levix

كل الملفات SVG متحركة لوحدها، من غير مكتبات. لو الجهاز مقفول عليه «تقليل الحركة»، بتظهر الصورة النهائية ثابتة.

## الفولدرات

- `icon/`: الأيقونة في 8 حالات، خلفيتها شفافة وشغالة على الفاتح والغامق.
- `visuals/`: الفيجوالز، كل واحد نسخة `light` ونسخة `dark`.
- `react/`: كومبوننت للوحة، ومعاه `assets/` فيه نفس الفيجوالز.

## التركيب في اللوحة

انسخ فولدر `react` جوه `frontend/src/components/levix`.

```tsx
import { LevixMark } from "./components/levix/LevixMark";
import { LevixHomeScene, LevixVisual } from "./components/levix/LevixVisual";

<LevixMark state={saving ? "loading" : saved ? "success" : "still"} size={56} />
<LevixVisual name="merge" className="w-64" />
```

`LevixHomeScene` مكانه جوه كارت الترحيب، والكارت محتاج `relative overflow-hidden`.

## الحالات

| الحالة | المكان | بتتكرر؟ |
|---|---|---|
| `intro` | فتح التطبيق | لأ |
| `idle` | الهيدر أو الترحيب | مرتين وتقف |
| `typing` | الـ AI بيكتب رد | آه |
| `loading` | أي انتظار | آه |
| `success` | عملية نجحت | لأ |
| `error` | عملية فشلت | لأ |
| `notify` | رسالة جديدة | لأ |
| `offline` | الاتصال مقطوع | آه |

ألوان النجاح والخطأ في الكومبوننت جاية من `--ok` و`--danger` في `index.css`.

استعمال ملف لوحده من غير React: `<img src="levix-loading.svg" width="64" alt="">`. الملف بيعيد حركته لما الصورة تتحمّل من جديد.
