import Link from "next/link";
import { ArrowRight, FileSpreadsheet, RefreshCw, ShieldCheck } from "lucide-react";
import { DemoButton } from "./demo-button";

const features = [
    { icon: RefreshCw, title: "Синхронізація з митницею", description: "MRNode отримує нові декларації в межах доступу компанії, коли користувач працює в кабінеті." },
    { icon: FileSpreadsheet, title: "Експорт в Excel", description: "Задавайте фільтри й порядок колонок для вибірки, яку використовуєте в роботі." },
    { icon: ShieldCheck, title: "Доступ і резервні копії", description: "Ролі компанії визначають доступ. Токени зберігаються зашифрованими; адміністратор має окреме керування резервними копіями." },
];
const steps = [
    { title: "Створіть акаунт", description: "Зареєструйтеся й налаштуйте свою компанію." },
    { title: "Додайте токен доступу", description: "Збережіть токен митного кабінету в налаштуваннях компанії." },
    { title: "Працюйте з архівом", description: "Переглядайте доступні МД, звіти й експорт після синхронізації." },
];

// Illustrative static figures only. No customer records, session data, requests or live statistics.
const sampleBars = [8, 12, 9, 16, 20, 13, 17, 14, 22, 19, 15, 13];
function CabinetPreview() {
    return (
        <figure className="mr-public-preview" aria-label="Демонстраційний вигляд кабінету MRNode">
            <div className="mr-public-preview-shell">
                <div className="mr-public-preview-top">
                    <span className="mr-public-brand mr-public-brand-small"><span className="mr-public-mark" aria-hidden="true" />MRNode</span>
                    <span>Навчальний простір</span>
                </div>
                <div className="mr-public-preview-body">
                    <h2>Огляд і звіти</h2>
                    <div className="mr-public-preview-stats">
                        <div><span>Оформлені МД</span><strong>178</strong></div>
                        <div><span>Митна вартість</span><strong>2,48 млн <small>грн</small></strong></div>
                    </div>
                    <div className="mr-public-preview-chart">
                        <h3>Динаміка декларацій · 2026</h3>
                        <div className="mr-public-bars" aria-hidden="true">
                            {sampleBars.map((value, i) => <div key={i} style={{ height: (value / 22 * 100) + "%" }} />)}
                        </div>
                        <div className="mr-public-chart-labels"><span>Січень</span><span>Грудень</span></div>
                    </div>
                    <div className="mr-public-preview-ledger"><span>Навчальна декларація № 001</span><small>ІМ / 40 / ДЕ</small></div>
                </div>
            </div>
            <figcaption>Приклад інтерфейсу · Синтетичні дані</figcaption>
        </figure>
    );
}
export function PublicHomeContent({ signedIn }: { signedIn: boolean }) {
    const entry = signedIn ? "/dashboard" : "/register";
    return (
        <main className="mr-public-main" lang="uk">
            <section className="mr-public-hero" aria-labelledby="public-hero-heading">
                <div>
                    <p className="mr-public-eyebrow">Для митних брокерів і бухгалтерів</p>
                    <h1 id="public-hero-heading">Митні декларації в одному робочому просторі</h1>
                    <p className="mr-public-lede">Архів МД, звіти за датою оформлення та експорт в Excel. Переглядайте дані своїх компаній, звіряйте платежі й зберігайте потрібні документи.</p>
                    <div className="mr-public-actions">
                        <Link href={entry} className="mr-public-button mr-public-primary">{signedIn ? "Перейти до кабінету" : "Розпочати безкоштовно"} <ArrowRight aria-hidden="true" size={18}/></Link>
                        {!signedIn && <DemoButton text="Переглянути демо" variant="outline" className="mr-public-button mr-public-secondary" />}
                    </div>
                    {!signedIn && <p className="mr-public-note">Безкоштовний доступ на етапі бета-тестування.</p>}
                </div>
                <CabinetPreview />
            </section>
            <section id="features" className="mr-public-section" aria-labelledby="public-features-heading">
                <div className="mr-public-section-heading">
                    <h2 id="public-features-heading">Інструменти для щоденної роботи</h2>
                    <Link href="/features" className="mr-public-text-link">Усі можливості <ArrowRight aria-hidden="true" size={16}/></Link>
                </div>
                <div className="mr-public-features">
                    {features.map(({icon: Icon,title,description}) => <article key={title} className="mr-public-feature"><Icon aria-hidden="true" size={24}/><h3>{title}</h3><p>{description}</p></article>)}
                </div>
            </section>
            <section id="how-it-works" className="mr-public-section" aria-labelledby="public-steps-heading">
                <h2 id="public-steps-heading">Як почати користуватися</h2>
                <ol className="mr-public-steps">
                    {steps.map(({title,description},i) => <li key={title}><span className="mr-public-stepnum" aria-hidden="true">0{i+1}</span><h3>{title}</h3><p>{description}</p></li>)}
                </ol>
                <Link href={entry} className="mr-public-button mr-public-primary">{signedIn ? "Перейти до кабінету" : "Перейти до реєстрації"} <ArrowRight aria-hidden="true" size={18}/></Link>
            </section>
        </main>
    );
}
