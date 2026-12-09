# MRNode: карта для агента

Почни з **одного рядка** нижче. Відкрий точку входу, знайди потрібний символ через `rg -n`, потім відкрий найближчий тест або імпорт. Не читай усе дерево, старі плани чи `docs/` за замовчуванням. Власнику відповідай українською.

| Задача | Точка входу → далі лише за потреби |
| --- | --- |
| Архів, пошук, дублікати | `src/actions/declarations.ts` → [підказки для архіву](AI_CONTEXT.md). |
| Декларація на екрані / PDF / час | [підказки для архіву](AI_CONTEXT.md), блок «Бланк і час». |
| Звіти, календар, дашборд | `src/app/dashboard/page.tsx` → `src/lib/report-periods.ts`, `src/actions/pilot-overview.ts` або `src/actions/analytics.ts`. |
| Excel | `src/app/dashboard/archive/export-utils.ts` → `src/app/api/archive/export-extended/route.ts`. |
| Синхронізація й пропуски | `src/lib/background-sync-worker.ts` → `src/lib/background-sync-planner.ts`, `src/lib/background-sync-customs.ts`; екран: `src/app/dashboard/sync/page.tsx`. |
| Видалення й відновлення МД | `src/actions/deleted-declarations.ts` → `src/lib/declaration-restore-worker.ts`. |
| Вхід, Google, пароль | `src/auth.ts`; за сценарієм: [Google](docs/GOOGLE_LOGIN.md) або [відновлення](docs/PASSWORD_RECOVERY.md). |
| Компанії, доступ, запрошення | `src/actions/companies.ts` → `src/lib/company-access.ts` або [запрошення](docs/invite-onboarding.md). |
| Пошта й адміністратор | `src/app/dashboard/admin/mail-check/page.tsx` → [монітор доставки](docs/automatic-mail-watch.md). |
| Візуал та мобільний UI | [Правила оформлення](docs/UI_STYLE.md), потім компонент потрібного екрана. |
| Схема й тести | `prisma/schema.prisma`, `.github/workflows/tests.yml`. Старт: `npx vitest run <файл-тесту>`; перевірки з PostgreSQL працюють в ізольованій базі CI. |

**Зміни й реліз.** Спочатку узгодь план. Готуй гілку та PR, додавай лише потрібні файли. Не пуш напряму в `main`. Злиття/деплой погоджуй окремо. Для релізу перевір свіжий готовий бекап і попередню версію для відкату. Render чекає результатів GitHub на `main`. Документацію без релізу зливай із `[skip render]` і звір журнал Render. Відкат лише за командою власника.

**Дані.** За замовчуванням синтетичні дані, ізольована БД, підмінені зовнішні запити. Робочі перевірки лише в погодженому пілоті. Не коміть реальні декларації, дампи, токени чи `.env`.

Коли переносиш точку входу, онови відповідний рядок карти в тому ж PR.
