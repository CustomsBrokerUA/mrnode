# MRNode: підказки для архіву

Не читай цей файл для інших задач. Загальні точки входу та правила роботи: [AGENTS.md](AGENTS.md).

## Список, підказки, підсумки

- `src/actions/declarations.ts`: `getDeclarationsPaginated` (сторінки), `getArchiveStatistics` (підсумки), `getArchiveAutocompleteSuggestions` (підказки). Клієнт: `src/app/dashboard/archive/page-client.tsx`; фільтри: `src/app/dashboard/archive/components/archive-filters/`.
- Рахуй і фільтруй серверно по всій дозволеній вибірці, не лише по відкритій сторінці. Використовуй короткі поля `src/lib/declaration-summary.ts`, не тяни повний XML у список. Підказки обмежуй, шукай по частині значення без урахування регістру.
- Для кількох компаній: `src/lib/multi-company-archive.ts`. Нормалізований номер МД має рахуватися один раз **після** обмеження доступу та **до** пагінації; не втрачай різні товари однієї МД в Excel. Для звірки періодів: `src/lib/report-periods.ts` та `src/app/api/archive/export-extended/__tests__/reports-parity.test.ts`.

## Бланк і час

- PDF: `src/app/api/archive/pdf/[id]/route.ts` → `src/lib/declaration-pdf/model.ts` → `src/lib/declaration-pdf/render.ts`. Спільний вміст граф: `src/lib/declaration-pdf/face.ts`; перегляд на екрані: `src/lib/declaration-pdf/screen-face.ts` та `src/app/dashboard/archive/components/pilot-declaration/`.
- Реєстрація і оформлення в деталях: `src/lib/customs-event-times.ts`. Не підміняй час оформлення часом сповіщення і не додавай київське зміщення вдруге до локальних цифр митниці.
- Повернення з деталей/PDF до того ж фільтра, сторінки й прокрутки: `src/app/dashboard/archive/archive-return-state.ts`. Щоб звірити сам макет, відкрий [документацію PDF](docs/declaration-pdf-export.md).
