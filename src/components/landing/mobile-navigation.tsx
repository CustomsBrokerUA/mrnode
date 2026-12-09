'use client';

import Link from 'next/link';
import { Menu } from 'lucide-react';
import { useRef } from 'react';
import { DemoButton } from './demo-button';

export function LandingMobileNavigation({ signedIn }: { signedIn: boolean }) {
    const menu = useRef<HTMLDetailsElement>(null);
    const trigger = useRef<HTMLElement>(null);
    const close = () => {
        if (menu.current) menu.current.open = false;
    };
    const routeLinks = [
        ['/features', 'Можливості'], ['/#how-it-works', 'Як це працює'], ['/pricing', 'Тарифи'],
        ['/about', 'Про нас'], ['/contacts', 'Контакти'], ['/privacy', 'Політика конфіденційності'],
    ];
    return (
        <div className="flex min-w-0 items-center gap-1 sm:gap-2 md:hidden">
            <Link href={signedIn ? '/dashboard' : '/register'} className="flex min-h-11 items-center rounded-lg bg-brand-blue px-2.5 text-sm font-semibold text-white sm:px-4">
                {signedIn ? 'Кабінет' : 'Реєстрація'}
            </Link>
            <details ref={menu} className="group" onKeyDown={event => {
                if (event.key === 'Escape' && menu.current?.open) {
                    event.preventDefault();
                    close();
                    trigger.current?.focus();
                }
            }}>
                <summary ref={trigger} aria-label="Меню сайту" className="grid h-11 w-11 cursor-pointer list-none place-items-center rounded-lg text-brand-blue focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-blue [&::-webkit-details-marker]:hidden">
                    <Menu aria-hidden="true" className="h-5 w-5" />
                </summary>
                <nav aria-label="Мобільна навігація" className="absolute inset-x-2 top-full max-h-[min(70dvh,34rem)] overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white p-2 text-sm text-slate-700 shadow-lg sm:left-auto sm:right-4 sm:w-72">
                    {routeLinks.map(([href, label]) => (
                        <Link key={href} href={href} onClick={close} className="flex min-h-11 items-center rounded-md px-3 py-2 hover:bg-slate-100">
                            {label}
                        </Link>
                    ))}
                    {!signedIn && <>
                        <DemoButton variant="ghost" text="Спробувати демо" showIcon={false} className="min-h-11 w-full rounded-md px-3 py-2 text-left hover:bg-slate-100" />
                        <Link href="/login" onClick={close} className="flex min-h-11 items-center rounded-md px-3 py-2 font-semibold hover:bg-slate-100">Увійти</Link>
                    </>}
                </nav>
            </details>
        </div>
    );
}
