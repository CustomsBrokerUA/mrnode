import "server-only";
import Link from "next/link";
import { DemoButton } from "./demo-button";
import { DemoAutoLogout } from "./demo-auto-logout";
import { auth } from "@/auth";
import { LandingMobileNavigation } from "./mobile-navigation";

export async function LandingHeader() {
    const session = await auth();
    const userLabel = session?.user?.name || session?.user?.email || 'Профіль';
    return (
        <header className="mr-public-header" lang="uk">
            <DemoAutoLogout email={session?.user?.email} />
            <div className="mr-public-header-inner">
                <Link href="/" className="mr-public-brand">
                    <span className="mr-public-mark" aria-hidden="true" />MRNode
                </Link>
                <nav aria-label="Навігація сайту" className="hidden items-center gap-5 md:flex mr-public-nav">
                    <Link href="/features">Можливості</Link>
                    <Link href="/#how-it-works">Як це працює</Link>
                    {!session?.user && <DemoButton variant="ghost" text="Демо" showIcon={false} className="mr-public-nav-demo" />}
                    <Link href="/pricing">Ціни</Link>
                </nav>
                <LandingMobileNavigation signedIn={!!session?.user} />
                <div className="hidden min-w-0 items-center gap-3 md:flex">
                    {session?.user ? (
                        <Link href="/dashboard" className="mr-public-button mr-public-secondary mr-public-account" title="Перейти до кабінету">
                            <span className="truncate">{userLabel}</span>
                        </Link>
                    ) : (
                        <>
                            <Link href="/login" className="mr-public-text-link">Увійти</Link>
                            <Link href="/register" className="mr-public-button mr-public-primary">Реєстрація</Link>
                        </>
                    )}
                </div>
            </div>
        </header>
    );
}
