'use client';

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { beginRegistration, confirmRegistration, resendRegistrationCode } from "@/actions/register";
import { Button, Input, PasswordInput, Label } from "@/components/ui";
import { ArrowLeft, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";

export default function RegisterForm({ invite, inviteUnavailable = false, googleButton, googleStatus }: { invite?: string; inviteUnavailable?: boolean; googleButton?: React.ReactNode; googleStatus?: string | null }) {
    const [error, setError] = useState<string | undefined>("");
    const [success, setSuccess] = useState<string | undefined>("");
    const [isPending, startTransition] = useTransition();
    const [ready, setReady] = useState(false);
    useEffect(() => setReady(true), []);
    const router = useRouter();

    const [challengeId, setChallengeId] = useState<string>();
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [code, setCode] = useState("");

    function onSubmit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setError("");
        setSuccess("");
        startTransition(async () => {
            try {
                if (!challengeId) {
                    if (new TextEncoder().encode(password).length > 72) {
                        setError("Скоротіть пароль і спробуйте ще раз.");
                        return;
                    }
                    const result = await beginRegistration(email, invite, password);
                    if (result.error) setError(result.error);
                    else if ("challengeId" in result && result.challengeId) setChallengeId(result.challengeId);
                    else if ("registered" in result && result.registered) {
                        setPassword("");
                        router.replace("/login");
                    }
                    return;
                }
                const result = await confirmRegistration(challengeId, code, password);
                if (result.error) setError(result.error);
                else if ("success" in result && result.success) {
                    setPassword("");
                    router.replace(result.invite ? `/login?invite=${result.invite}` : "/login");
                }
            } catch {
                setError("Не вдалося виконати дію. Спробуйте ще раз.");
            }
        });
    }

    function resend() {
        if (!challengeId) return;
        setError("");
        setSuccess("");
        startTransition(async () => {
            try {
                const result = await resendRegistrationCode(challengeId);
                if (result.error) setError(result.error);
                else {
                    setCode("");
                    setSuccess("Новий код надіслано. Попередній більше не діє.");
                }
            } catch {
                setError("Не вдалося надіслати код. Спробуйте ще раз.");
            }
        });
    }

    return (
        <div className="min-h-screen grid lg:grid-cols-2">
            {/* Right Side - Visual */}
            <div className="hidden lg:flex flex-col justify-center p-12 bg-slate-900 text-white relative overflow-hidden order-2">
                <div className="absolute top-0 right-0 w-96 h-96 bg-brand-teal/10 rounded-full blur-3xl -translate-y-1/2 translate-x-1/2" />
                <div className="absolute bottom-0 left-0 w-96 h-96 bg-blue-500/10 rounded-full blur-3xl translate-y-1/2 -translate-x-1/2" />

                <div className="relative z-10 max-w-lg mx-auto space-y-6">
                    <h2 className="text-3xl font-bold">Приєднуйтесь до професіоналів</h2>
                    <ul className="space-y-4 text-slate-300">
                        <li className="flex items-center gap-3">
                            <div className="w-6 h-6 rounded-full bg-brand-teal/20 text-brand-teal flex items-center justify-center text-xs">✓</div>
                            Безлімітна синхронізація МД
                        </li>
                        <li className="flex items-center gap-3">
                            <div className="w-6 h-6 rounded-full bg-brand-teal/20 text-brand-teal flex items-center justify-center text-xs">✓</div>
                            Експорт у будь-який формат
                        </li>
                        <li className="flex items-center gap-3">
                            <div className="w-6 h-6 rounded-full bg-brand-teal/20 text-brand-teal flex items-center justify-center text-xs">✓</div>
                            Підтримка 24/7
                        </li>
                    </ul>
                </div>
            </div>

            {/* Left Side - Form */}
            <div className="flex items-center justify-center p-8 bg-white order-1">
                <div className="w-full max-w-sm space-y-8">
                    <Link href="/" className="inline-flex items-center text-sm text-slate-600 hover:text-brand-blue transition-colors">
                        <ArrowLeft className="mr-2 h-4 w-4" />
                        На головну
                    </Link>

                    <div className="flex flex-col space-y-2 text-center">
                        <h1 className="text-2xl font-bold tracking-tight text-brand-blue">
                            {challengeId ? "Підтвердьте пошту" : "Створити акаунт"}
                        </h1>
                        <p className="text-sm text-slate-500">
                            {challengeId ? `Введіть код, який ми надіслали на ${email.trim()}. Код діє 15 хвилин.` : "Почніть роботу з MRNode вже сьогодні"}
                        </p>
                    </div>

                    {inviteUnavailable && <p role="status" className="text-sm text-amber-800 dark:text-amber-300">Посилання на запрошення більше не діє. Попросіть власника надіслати нове. Ви все ще можете увійти або створити акаунт.</p>}
                    {invite && <p className="text-sm text-slate-600">Використайте пошту, на яку вас запросили. Після входу ви повернетеся до запрошення.</p>}
                    <form method="post" onSubmit={onSubmit} className="space-y-4">
                        {challengeId ? (
                            <div className="space-y-2">
                                <Label htmlFor="registration-code">Код із листа</Label>
                                <Input name="code" id="registration-code" type="text" inputMode="numeric"
                                    autoComplete="one-time-code" spellCheck={false} maxLength={6} pattern="[0-9]{6}"
                                    value={code} onChange={event => setCode(event.target.value.replace(/[^0-9]/g, ""))}
                                    placeholder="6 цифр" required autoFocus disabled={isPending} />
                                <Button type="button" variant="outline" onClick={resend} disabled={isPending}>Надіслати новий код</Button>
                            </div>
                        ) : <>
                            <div className="space-y-2">
                                <Label htmlFor="email">Електронна пошта</Label>
                                <Input name="email" id="email" placeholder="name@company.com" required type="email"
                                    autoComplete="email" maxLength={254} value={email} onChange={event => setEmail(event.target.value)}
                                    disabled={!ready || isPending} />
                            </div>
                            <div className="space-y-2">
                                <Label htmlFor="password">Пароль</Label>
                                <PasswordInput name="password" id="password" required autoComplete="new-password" minLength={6}
                                    maxLength={72} value={password} onChange={event => setPassword(event.target.value)}
                                    disabled={!ready || isPending} />
                            </div>
                        </>}
                        {error && (
                            <div role="alert" className="p-3 rounded-md bg-red-50 text-red-500 text-sm font-medium">
                                {error}
                            </div>
                        )}
                        {success && (
                            <div role="status" className="p-3 rounded-md bg-emerald-50 text-emerald-500 text-sm font-medium">
                                {success}
                            </div>
                        )}
                        <Button className="w-full bg-brand-teal hover:bg-cyan-600" disabled={!ready || isPending} type="submit">
                            {isPending && (
                                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            )}
                            {challengeId ? "Підтвердити й створити акаунт" : "Створити акаунт"}
                        </Button>
                        {challengeId && <Button type="button" variant="outline" className="w-full" disabled={isPending}
                            onClick={() => { setChallengeId(undefined); setCode(""); setError(""); setSuccess(""); }}>Змінити пошту або почати знову</Button>}
                    </form>
                    {googleStatus && <p role="status" className="text-sm text-slate-700">{googleStatus}</p>}
                    {!challengeId && googleButton}

                    <p className="px-8 text-center text-sm text-slate-500">
                        Натискаючи, ви погоджуєтесь з нашими{" "}
                        <Link href="#" className="underline underline-offset-4 hover:text-brand-blue">
                            Умовами використання
                        </Link>{" "}
                        та{" "}
                        <Link href="#" className="underline underline-offset-4 hover:text-brand-blue">
                            Політикою конфіденційності
                        </Link>
                        .
                    </p>

                    <div className="text-center text-sm text-slate-500">
                        Вже маєте акаунт?{" "}
                        <Link href={invite ? `/login?invite=${invite}` : "/login"} className="font-semibold text-brand-blue hover:text-slate-800 underline underline-offset-4">
                            Увійти
                        </Link>
                    </div>
                </div>
            </div>
        </div>
    );
}
