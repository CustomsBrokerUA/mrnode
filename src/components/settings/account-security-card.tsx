"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ShieldCheck, X } from "lucide-react";

import type { AccountSecuritySuggestion } from "./account-security-recommendation";

const dismissedThisVisit = new Set<string>();

export function AccountSecurityCard({ suggestion, dismissalKey }: {
    suggestion: AccountSecuritySuggestion;
    dismissalKey: string;
}) {
    const [visibleKey, setVisibleKey] = useState<string | null>(null);
    const storageKey = `mrnode:account-security-card:${dismissalKey}`;

    useEffect(() => {
        try {
            setVisibleKey(!dismissedThisVisit.has(storageKey) && window.localStorage.getItem(storageKey) === null ? dismissalKey : null);
        } catch {
            // If we cannot remember a dismissal, do not show a recurring suggestion.
            setVisibleKey(null);
        }

        const dismissFromOtherTab = (event: StorageEvent) => {
            if (event.key === storageKey && event.newValue === "1") setVisibleKey(null);
        };
        window.addEventListener("storage", dismissFromOtherTab);
        return () => window.removeEventListener("storage", dismissFromOtherTab);
    }, [dismissalKey, storageKey]);

    if (visibleKey !== dismissalKey) return null;

    const password = suggestion === "password";
    const dismiss = () => {
        dismissedThisVisit.add(storageKey);
        try { window.localStorage.setItem(storageKey, "1"); } catch {}
        setVisibleKey(null);
    };
    return (
        <aside aria-label="Додатковий спосіб входу до MRNode"
            className="relative mx-auto mb-4 flex max-w-7xl min-w-0 items-start gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-3 pe-14 text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 sm:px-4 sm:pe-14">
            <ShieldCheck aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-slate-500 dark:text-slate-300" />
            <div className="min-w-0">
                <p className="text-sm font-medium">{password ? "Додайте пароль для входу в MRNode" : "Спробуйте додати вхід через Google"}</p>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                    {password ? "Зможете увійти й без доступу до Google." : "Якщо у вашому Google-акаунті та сама пошта, можна підключити його як додатковий спосіб входу."}
                </p>
                <Link href="/dashboard/settings?section=account#google-account"
                    className="inline-flex min-h-11 items-center text-sm font-medium text-blue-700 underline decoration-blue-400 underline-offset-2 dark:text-blue-300">
                    Налаштування облікового запису
                </Link>
            </div>
            <button type="button" aria-label="Більше не показувати цю пораду" onClick={dismiss}
                className="absolute end-1 top-1 inline-flex h-11 w-11 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800">
                <X aria-hidden="true" className="h-5 w-5" />
            </button>
        </aside>
    );
}
