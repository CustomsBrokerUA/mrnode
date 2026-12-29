import { LandingHeader } from "@/components/landing/header";
import { LandingFooter } from "@/components/landing/footer";
import { ArrowRight, RefreshCw, FileSpreadsheet, ShieldCheck, PieChart, Users, Search } from "lucide-react";
import Link from "next/link";

const features = [
    { icon: RefreshCw, title: "Синхронізація з митницею", description: "MRNode завантажує список декларацій і доступні деталі через API Держмитслужби, коли ви працюєте в кабінеті. Стан та помилки можна перевірити окремо для кожної компанії." },
    { icon: Search, title: "Архів і пошук", description: "Фільтруйте декларації за періодом та іншими доступними параметрами, шукайте за номером МД або даними товарів і переглядайте збережені деталі." },
    { icon: FileSpreadsheet, title: "Експорт в Excel", description: "Вибирайте компанії, колонки та записи для звіту. Експортуйте загальні дані або детальні товарні рядки в Excel." },
    { icon: PieChart, title: "Огляд і звіти", description: "Аналізуйте кількість оформлених МД, митну вартість і платежі за підтвердженою датою оформлення. Періоди та компанії обираєте самі." },
    { icon: Users, title: "Робота з компаніями", description: "Працюйте з кількома компаніями з одного акаунта. Доступ до кожної визначається роллю та наданими правами." },
    { icon: ShieldCheck, title: "Захист доступу", description: "Токени доступу зберігаються зашифрованими. Ролі обмежують дії користувачів; адміністратор має окремі інструменти резервного копіювання." },
];
export default function FeaturesPage() {
    return <div className="mr-public-page">
        <LandingHeader />
        <main className="mr-public-main mr-public-subpage" lang="uk">
            <header className="mr-public-subhead"><p className="mr-public-eyebrow">Можливості</p><h1>Усе для роботи з митними деклараціями</h1>
                <p>Від отримання декларації до архіву, звіту та Excel. Переглядайте й повторно використовуйте дані, доступні вашому обліковому запису.</p>
            </header>
            <div className="mr-public-features mr-public-subfeatures">
                {features.map(({ icon: Icon, title, description }) => <article className="mr-public-feature" key={title}><Icon aria-hidden="true" size={24}/><h2>{title}</h2><p>{description}</p></article>)}
            </div>
            <section className="mr-public-subcall"><div><h2>Готові почати?</h2><p>Створіть акаунт або дізнайтесь, як працює MRNode.</p></div>
                <Link href="/register" className="mr-public-button mr-public-primary">Реєстрація <ArrowRight size={18} aria-hidden="true"/></Link>
                <Link href="/#how-it-works" className="mr-public-text-link">Як це працює</Link>
            </section>
        </main>
        <LandingFooter />
    </div>;
}
