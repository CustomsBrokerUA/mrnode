import { LandingHeader } from "@/components/landing/header";
import { LandingFooter } from "@/components/landing/footer";
import { CheckCircle2 } from "lucide-react";
import Link from "next/link";

const included = [
    "Необмежена кількість компаній",
    "Автоматична синхронізація списку та деталей декларацій",
    "Повна аналітика та звіти",
    "Експорт в Excel без обмежень",
    "Пріоритетна підтримка",
    "Шифрування за стандартом AES-256"
];
export default function PricingPage() {
    return <div className="mr-public-page">
        <LandingHeader />
        <main className="mr-public-main mr-public-subpage" lang="uk">
            <header className="mr-public-subhead"><p className="mr-public-eyebrow">Наразі триває відкритий Бета-тест</p><h1>Прозорі тарифи для вашого бізнесу</h1>
                <p>Ми віримо, що MRNode має бути доступним кожному брокеру. Під час бета-тестування всі функції системи доступні <strong>безкоштовно</strong>.</p>
            </header>
            <section className="mr-public-pricing" aria-labelledby="mr-payment-label">
                <div><h2 id="mr-payment-label">Тариф &quot;Early Adopter&quot;</h2><p>Допоможіть нам зробити продукт кращим і отримайте безкоштовний доступ до всіх можливостей.</p>
                    <ul>{included.map(item=><li key={item}><CheckCircle2 size={20} aria-hidden="true"/>{item}</li>)}</ul>
                </div>
                <div className="mr-public-price"><span>Ціна під час Бета</span><strong>0 грн</strong><p>Назавжди для тих, хто приєднався зараз (уточнюється умови підписки)</p><Link href="/register" className="mr-public-button mr-public-primary">Почати зараз</Link></div>
            </section>
            <aside className="mr-public-pricing-note"><p><strong>Важливо:</strong> Вартість підписки в майбутньому буде сформована на основі відгуків користувачів. Ми гарантуємо спеціальні умови для наших перших клієнтів, які допомагають проекту розвиватися зараз.</p></aside>
        </main>
        <LandingFooter />
    </div>;
}
