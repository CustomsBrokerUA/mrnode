import Link from "next/link";

export function GooglePrivacyNotice() {
    return (
        <p className="text-sm text-slate-600 dark:text-slate-300">
            MRNode використовує базові дані Google для входу й керування профілем.{" "}
            <Link href="/privacy#google" className="underline underline-offset-2">Як ми обробляємо ці дані</Link>
        </p>
    );
}
