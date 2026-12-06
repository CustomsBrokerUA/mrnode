# MRNode: карта для агента

Next.js, Prisma/Postgres, Vitest. Власнику відповідай українською.

**Порядок.** Власник задає напрям. Запропонуй короткий план і дочекайся погодження перед виконанням. Погоджені зміни готуй в окремій гілці та PR. Не пуш у `main`; злиття й деплой лише після окремого погодження. Перед комітом перевір `git status -sb` і `git diff`; додавай лише потрібні файли.

**Читай вузько.** Обери один рядок нижче. Спочатку відкрий точку входу й знайди потрібну функцію через `rg -n` або `git grep -n`. Далі читай лише потрібний імпорт і найближчий тест. Не скануй усе дерево й не відкривай `docs/` або `AI_CONTEXT.md` за замовчуванням.

| Задача | Звідки почати → куди далі за потреби |
| --- | --- |
| Вхід / сесія | `src/actions/login.ts` → `src/auth.ts`; екран: `src/app/login/page.tsx`. |
| Компанії / права | `src/actions/companies.ts` → `src/lib/company-access.ts`; підключення: `src/app/dashboard/companies/new/page-client.tsx`. |
| Синхронізація 60.1/61.1 | `src/actions/sync.ts` → `src/lib/customs-api.ts`; автозапуск: `src/actions/sync-incremental.ts`; екран: `src/app/dashboard/sync/page.tsx`. |
| Архів / фільтри / суми | `src/actions/declarations.ts` → `src/app/dashboard/archive/page-client.tsx`; для деталей відкрий `AI_CONTEXT.md`. |
| Excel | `src/app/dashboard/archive/export-utils.ts`; усі відфільтровані рядки розширеного експорту: `src/app/api/archive/export-extended/route.ts`. |
| База / схема | `prisma/schema.prisma` → потрібна міграція у `prisma/migrations/`. |
| Тести / збірка | `package.json` і `.github/workflows/tests.yml`. Почни з `npx vitest run <шлях-до-тесту>`; типові: `src/lib/__tests__/customs-api.test.ts`, `src/app/dashboard/archive/__tests__/export-utils.test.ts`. |
| Деплой | Спершу перевір пов’язану гілку й Auto-Deploy в Render Settings; не вважай їх відомими з коду. Не запускай деплой для перевірки. |

**Дані.** Тести лише на синтетичних даних, ізольованій БД і підміненому API митниці. Не запускай міграції чи синхронізацію на робочій БД; не виводь і не коміть токени, `.env`, дампи або реальні декларації.
