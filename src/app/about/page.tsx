import { LandingHeader } from "@/components/landing/header";
import { LandingFooter } from "@/components/landing/footer";
import { Target, FileSpreadsheet, Users } from "lucide-react";
import Link from "next/link";

export default function AboutPage() {
    return <div className="mr-public-page">
        <LandingHeader />
        <main className="mr-public-main mr-public-subpage" lang="uk">
            <header className="mr-public-subhead"><p className="mr-public-eyebrow">Про MRNode</p><h1>Менше ручної роботи з митними даними</h1>
                <p>MRNode створений для щоденних задач українських митних брокерів і бухгалтерів: від збереження декларації до підготовки звіту.</p>
            </header>
            <section className="mr-public-section"><h2>Що важливо для продукту</h2><div className="mr-public-features">
                <article className="mr-public-feature"><Target aria-hidden="true"/><h3>Зрозумілі дані</h3><p>Розділяти показники за періодами, компаніями та доступними деклараціями.</p></article>
                <article className="mr-public-feature"><FileSpreadsheet aria-hidden="true"/><h3>Менше рутини</h3><p>Повторно використовувати вже отримані дані в архіві, аналізі й Excel.</p></article>
                <article className="mr-public-feature"><Users aria-hidden="true"/><h3>Зворотний зв’язок</h3><p>Покращувати робочий простір на основі потреб користувачів.</p></article>
            </div></section>
            <section className="mr-public-subcall"><div><h2>Маєте пропозицію?</h2><p>Розкажіть, як MRNode може краще допомагати у вашій роботі.</p></div><Link href="/contacts" className="mr-public-button mr-public-primary">Контакти</Link></section>
        </main>
        <LandingFooter />
    </div>;
}
