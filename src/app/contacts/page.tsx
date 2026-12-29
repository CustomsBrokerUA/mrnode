import { LandingHeader } from "@/components/landing/header";
import { LandingFooter } from "@/components/landing/footer";
import Link from "next/link";
import { Mail, Phone, Building, Clock } from "lucide-react";

export default function ContactsPage() {
    return <div className="mr-public-page">
        <LandingHeader />
        <main className="mr-public-main mr-public-subpage" lang="uk">
            <header className="mr-public-subhead"><p className="mr-public-eyebrow">Контакти</p><h1>Зв’яжіться з нами</h1>
                <p>Питання щодо MRNode, пропозиції та відгуки від користувачів.</p>
            </header>
            <div className="mr-public-contact-grid">
                <section className="mr-public-feature"><h2>Контактна інформація</h2>
                    <dl className="mr-public-contact-list">
                        <div><Building aria-hidden="true"/><div><dt>Організація</dt><dd>ФОП Осташевський Андрій Олексійович</dd></div></div>
                        <div><Mail aria-hidden="true"/><div><dt>Електронна пошта</dt><dd><a href="mailto:info@brokerua.com">info@brokerua.com</a></dd></div></div>
                        <div><Phone aria-hidden="true"/><div><dt>Телефон</dt><dd><a href="tel:+380973691757">+380973691757</a></dd></div></div>
                        <div><Clock aria-hidden="true"/><div><dt>Графік роботи</dt><dd>Пн-Пт: 09:00 - 18:00</dd></div></div>
                    </dl>
                </section>
                <section className="mr-public-feature"><h2>Напишіть нам</h2><p>Надішліть питання через ваш поштовий застосунок. Кнопка відкриє новий лист, але не надсилатиме його автоматично.</p>
                    <a className="mr-public-button mr-public-primary mr-public-contact-action" href="mailto:info@brokerua.com"><Mail size={18} aria-hidden="true"/>Відкрити пошту</a>
                    <p className="mr-public-note">Перед надсиланням ознайомтеся з <Link href="/privacy">політикою конфіденційності</Link>. Не додавайте паролі, токени або дані клієнтів до звичайного листа.</p>
                </section>
            </div>
        </main>
        <LandingFooter />
    </div>;
}
