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

## Обов’язкові навички для задач MRNode

На початку задачі вибери **всі доречні** навички з таблиці й прочитай їхній `SKILL.md` до змін або перевірок. Застосовуй потрібні кроки, а не просто перелічуй назви. Якщо навички немає в новій робочій копії, відкрий офіційне джерело й застосуй сумісні кроки доступними інструментами. Якщо конкретна перевірка недоступна, чесно вкажи це в підсумку.

| Коли | Навичка та мінімальна перевірка |
| --- | --- |
| Зміни в інтерфейсі | [Playwright Interactive](https://github.com/openai/skills/blob/main/skills/.curated/playwright-interactive/SKILL.md): перевірити в браузері на комп’ютері й телефоні; для архіву, дашборду та Excel перевірити активну, іншу і кілька дозволених компаній. |
| SQL, дублікати, індекси, міграції, черги | [PostgreSQL Best Practices](https://github.com/supabase/agent-skills/blob/main/skills/supabase-postgres-best-practices/SKILL.md): перевірити на ізольованому PostgreSQL; для швидкодії звірити план запиту, для черг перевірити повтор і відновлення. |
| React, Next.js, швидкодія | [React Best Practices](https://github.com/vercel-labs/agent-skills/blob/main/skills/react-best-practices/SKILL.md): шукати послідовні й зайві завантаження; кеш не повинен змішувати дані компаній. |
| Перевірки GitHub не проходять | [GitHub CI Fix](https://github.com/openai/skills/blob/main/skills/.curated/gh-fix-ci/SKILL.md): звірити точний коміт і журнал, повторити вузький тест, відрізнити дефект коду від нестабільного тесту. |
| Збій Render, процесів або фонова синхронізація | [Render Debug](https://github.com/render-oss/skills/blob/main/skills/render-debug/SKILL.md): звірити версію, стан процесу й час у журналі; не вгадувати причину за самим розкладом повторів. |
| Авторизація, ролі, дані та резервні копії | [Security Best Practices](https://github.com/openai/skills/blob/main/skills/.curated/security-best-practices/SKILL.md): перевірити ізоляцію компаній, відкликання доступу, PDF/Excel і зберігання даних захисними методами на синтетичних записах. |

У підсумку назви застосовані навички, перевірені сценарії та прогалини. Правила доступу, тестових даних і релізів нижче діють завжди: навичка не дозволяє запускати неперевірені скрипти, вимикати обмеження середовища, розширювати доступ або змінювати робочий сайт без окремого погодження.

**Зміни й реліз.** Спочатку узгодь план. Готуй гілку та PR, додавай лише потрібні файли. Не пуш напряму в `main`. Злиття/деплой погоджуй окремо. Для релізу перевір свіжий готовий бекап і попередню версію для відкату. Render чекає результатів GitHub на `main`. Документацію без релізу зливай із `[skip render]` і звір журнал Render. Відкат лише за командою власника.

**Дані.** За замовчуванням синтетичні дані, ізольована БД, підмінені зовнішні запити. Робочі перевірки лише в погодженому пілоті. Не коміть реальні декларації, дампи, токени чи `.env`.

Коли переносиш точку входу, онови відповідний рядок карти в тому ж PR.
