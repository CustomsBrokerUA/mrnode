import Link from "next/link";

export function LandingFooter() {
    return (
        <footer className="mr-public-footer" lang="uk">
            <div className="mr-public-footer-inner">
                <div className="mr-public-footer-grid">
                    <div>
                        <Link href="/" className="mr-public-brand"><span className="mr-public-mark" aria-hidden="true" />MRNode</Link>
                        <p>Робочий простір для митних декларацій.</p>
                        <address>
                            <strong>ФОП Осташевський Андрій Олексійович</strong>
                            <a href="tel:+380973691757">+380973691757</a>
                            <a href="mailto:info@brokerua.com">info@brokerua.com</a>
                        </address>
                    </div>
                    <nav aria-label="Продукт"><h2>Продукт</h2><ul>
                        <li><Link href="/features">Можливості</Link></li>
                        <li><Link href="/pricing">Тарифи</Link></li>
                    </ul></nav>
                    <nav aria-label="Компанія"><h2>Компанія</h2><ul>
                        <li><Link href="/about">Про нас</Link></li>
                        <li><Link href="/contacts">Контакти</Link></li>
                        <li><Link href="/privacy">Політика конфіденційності</Link></li>
                    </ul></nav>
                </div>
                <p className="mr-public-copyright">© {new Date().getFullYear()} MRNode. Всі права захищені.</p>
            </div>
        </footer>
    );
}
