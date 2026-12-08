'use client';

import { useState } from "react";
import Link from "next/link";
import { Button, Input, Label, Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui";
import { CheckCircle2, Building2, Users, User, Key, HelpCircle, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { saveCompanyData, saveProfileData } from "./actions";
import { readInviteToken } from "@/lib/invitation-token";
import { COMPANY_IDENTIFIER_HINT, COMPANY_IDENTIFIER_PATTERN } from "@/lib/company-identifier";
import CustomsTokenInstructionModal from "@/components/customs-token-instruction-modal";

export default function OnboardingClient({ pilot = false }: { pilot?: boolean }) {
    const [step, setStep] = useState(pilot ? 0 : 1);
    const [isTokenModalOpen, setIsTokenModalOpen] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const router = useRouter();
    const [joining, setJoining] = useState(false);
    const [error, setError] = useState("");

    function openInvitation(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const raw = String(new FormData(event.currentTarget).get("invite") ?? "").trim();
        let token = readInviteToken(raw);
        if (!token) {
            try {
                const path = new URL(raw, window.location.origin).pathname;
                token = readInviteToken(/^\/invite\/([^/]+)\/?$/.exec(path)?.[1]);
            } catch { /* Show the same validation error for malformed links. */ }
        }
        if (!token) return setError("Вставте повне посилання на запрошення від власника компанії.");
        router.push(`/invite/${token}`);
    }

    // Handle step 2 form submission using Server Action
    async function handleCompanySubmit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setIsLoading(true);

        const formData = new FormData(event.currentTarget);
        const result = await saveCompanyData({}, formData);

        if ("success" in result && result.success) {
            setStep(3);
        } else {
            alert(result.error); // Simple error handling for MVP
        }
        setIsLoading(false);
    }

    async function handleProfileSubmit(event: React.FormEvent<HTMLFormElement>) {
        event.preventDefault();
        setIsLoading(true);

        const formData = new FormData(event.currentTarget);
        const result = await saveProfileData({}, formData);

        if ((result as any).success) {
            setStep(2);
        } else {
            alert((result as any).error);
        }

        setIsLoading(false);
    }

    function finishOnboarding() {
        router.push(pilot ? '/dashboard/archive' : '/dashboard');
    }

    return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
            <div className="w-full max-w-2xl">
                {step === 0 && (
                    <Card>
                        <CardHeader>
                            <h1 className="text-2xl font-bold">Почнімо роботу в MRNode</h1>
                            <p className="text-slate-600 dark:text-slate-300">Як ви хочете приєднатися?</p>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            <div className="grid gap-3 sm:grid-cols-2">
                                <button type="button" className="rounded-lg border p-4 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                                    onClick={() => { setError(""); setStep(1); }}>
                                    <Building2 className="mb-2 size-5" aria-hidden />
                                    <strong>Підключити свою компанію</strong>
                                    <span className="mt-1 block text-sm">Вкажіть код компанії й токен Держмитслужби.</span>
                                </button>
                                <button type="button" className="rounded-lg border p-4 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                                    aria-expanded={joining} aria-controls="join-invitation"
                                    onClick={() => { setError(""); setJoining(value => !value); }}>
                                    <Users className="mb-2 size-5" aria-hidden />
                                    <strong>Приєднатися до наявної</strong>
                                    <span className="mt-1 block text-sm">Відкрийте запрошення від власника. Токен не потрібен.</span>
                                </button>
                            </div>
                            {joining && <form id="join-invitation" className="space-y-3" onSubmit={openInvitation}>
                                <Label htmlFor="invitation-link">Посилання на запрошення</Label>
                                <Input name="invite" id="invitation-link" required autoComplete="off" />
                                <Button type="submit">Відкрити запрошення</Button>
                                <p className="text-sm">Немає посилання? Попросіть власника запросити вас. Якщо вже маєте доступ, <Link className="underline" href="/dashboard/companies">відкрийте «Мої компанії»</Link>.</p>
                                {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
                            </form>}
                        </CardContent>
                    </Card>
                )}
                {/* Progress Steps */}
                {step > 0 && <div className="mb-8">
                    <div className="flex items-center justify-between relative">
                        <div className="absolute left-0 top-1/2 -translate-y-1/2 w-full h-1 bg-slate-200 -z-10" />

                        {/* Step 1 Indicator */}
                        <div className={`flex flex-col items-center gap-2 bg-slate-50 px-2 ${step >= 1 ? 'text-brand-blue' : 'text-slate-400'}`}>
                            <div className={`w-10 h-10 rounded-full flex items-center justify-center border-2 transition-colors ${step >= 1 ? 'bg-brand-blue border-brand-blue text-white' : 'bg-white border-slate-300'}`}>
                                <User className="w-5 h-5" />
                            </div>
                            <span className="text-sm font-medium">Профіль</span>
                        </div>

                        {/* Step 2 Indicator */}
                        <div className={`flex flex-col items-center gap-2 bg-slate-50 px-2 ${step >= 2 ? 'text-brand-blue' : 'text-slate-400'}`}>
                            <div className={`w-10 h-10 rounded-full flex items-center justify-center border-2 transition-colors ${step >= 2 ? 'bg-brand-blue border-brand-blue text-white' : 'bg-white border-slate-300'}`}>
                                <Building2 className="w-5 h-5" />
                            </div>
                            <span className="text-sm font-medium">Компанія</span>
                        </div>

                        {/* Step 3 Indicator */}
                        <div className={`flex flex-col items-center gap-2 bg-slate-50 px-2 ${step >= 3 ? 'text-brand-blue' : 'text-slate-400'}`}>
                            <div className={`w-10 h-10 rounded-full flex items-center justify-center border-2 transition-colors ${step >= 3 ? 'bg-brand-blue border-brand-blue text-white' : 'bg-white border-slate-300'}`}>
                                <CheckCircle2 className="w-5 h-5" />
                            </div>
                            <span className="text-sm font-medium">Готово</span>
                        </div>
                    </div>
                </div>}

                {/* Step 1: Profile Setup */}
                {step === 1 && (
                    <Card>
                        <CardHeader>
                            <CardTitle>Налаштування профілю</CardTitle>
                            <CardDescription>Розповіть трохи про себе</CardDescription>
                        </CardHeader>
                        <CardContent>
                            <form onSubmit={handleProfileSubmit} className="space-y-4">
                                <div className="space-y-4">
                                    <div className="grid grid-cols-2 gap-4">
                                        <div className="space-y-2">
                                            <Label htmlFor="firstName">Ім'я</Label>
                                            <Input name="firstName" id="firstName" required placeholder="Іван" />
                                        </div>
                                        <div className="space-y-2">
                                            <Label htmlFor="lastName">Прізвище</Label>
                                            <Input name="lastName" id="lastName" required placeholder="Петренко" />
                                        </div>
                                    </div>
                                    <div className="flex flex-wrap justify-end gap-2 pt-4">
                                        {pilot && <Button type="button" variant="ghost" onClick={() => setStep(0)}>Назад</Button>}
                                        <Button type="submit" disabled={isLoading}>
                                            {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                                            Далі: Компанія
                                        </Button>
                                    </div>
                                </div>
                            </form>
                        </CardContent>
                    </Card>
                )}

                {/* Step 2: Company & Token Setup */}
                {step === 2 && (
                    <Card>
                        <CardHeader>
                            <CardTitle>Підключення компанії</CardTitle>
                            <CardDescription>
                                Для нової компанії заповніть усі поля. {pilot
                                    ? 'Якщо вас запросили до наявної компанії, поверніться до вибору й відкрийте запрошення.'
                                    : 'Якщо ви вже маєте доступ до компанії в MRNode, достатньо її коду. Якщо ще не маєте доступу, відкрийте запрошення від власника.'}
                            </CardDescription>
                        </CardHeader>
                        <CardContent>
                            <form onSubmit={handleCompanySubmit} className="space-y-6">
                                <div className="space-y-4">
                                    <div className="space-y-2">
                                        <Label htmlFor="companyName">Назва компанії</Label>
                                        <Input name="companyName" id="companyName" placeholder="ТОВ 'Приклад'" />
                                    </div>
                                    <div className="space-y-2">
                                        <Label htmlFor="edrpou">ЄДРПОУ / РНОКПП</Label>
                                        <Input name="edrpou" id="edrpou" required inputMode="numeric" pattern={COMPANY_IDENTIFIER_PATTERN} title={COMPANY_IDENTIFIER_HINT} aria-describedby="edrpou-hint" placeholder="12345678 або 1234567890" />
                                        <p id="edrpou-hint" className="text-xs text-slate-500">{COMPANY_IDENTIFIER_HINT}</p>
                                    </div>
                                </div>

                                <div className="p-4 bg-blue-50 border border-blue-100 rounded-xl space-y-4">
                                    <div className="flex items-start gap-3">
                                        <div className="mt-1 bg-brand-teal/10 p-2 rounded-lg text-brand-teal">
                                            <Key className="w-5 h-5" />
                                        </div>
                                        <div className="flex-1 space-y-1">
                                            <Label htmlFor="token" className="text-brand-blue font-semibold">API Токен Держмитслужби</Label>
                                            <p className="text-xs text-slate-500">
                                                Необхідний для завантаження декларацій. Ми шифруємо його за стандартом AES-256.
                                            </p>
                                        </div>
                                    </div>
                                    <Input
                                        name="token"
                                        id="token"
                                        type="password"
                                        placeholder="Вставте ваш токен тут..."
                                        className="bg-white"
                                    />
                                    <div className="text-xs text-slate-500 flex items-center gap-1">
                                        <HelpCircle className="w-3 h-3" />
                                        <button type="button" onClick={() => setIsTokenModalOpen(true)} className="underline hover:text-brand-blue">
                                            Де знайти цей токен? (Інструкція)
                                        </button>
                                    </div>
                                </div>

                                <div className="flex flex-wrap justify-end gap-2 pt-2">
                                    <Button type="button" variant="ghost" onClick={() => setStep(1)}>Назад</Button>
                                    <Button type="submit" disabled={isLoading}>
                                        {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                                        Зберегти та підключити
                                    </Button>
                                </div>
                            </form>
                        </CardContent>
                    </Card>
                )}

                {/* Step 3: Success & Sync Info */}
                {step === 3 && (
                    <Card className="text-center py-8">
                        <CardContent className="space-y-6">
                            <div className="w-20 h-20 bg-green-100 text-green-600 rounded-full flex items-center justify-center mx-auto mb-4">
                                <CheckCircle2 className="w-10 h-10" />
                            </div>
                            <div className="space-y-2">
                                <h2 className="text-2xl font-bold text-brand-blue">Все налаштовано!</h2>
                                <p className="text-slate-600 max-w-md mx-auto">
                                    Ваша компанія успішно додана. Відкрийте архів, щоб почати роботу. Стан завантаження декларацій видно в розділі «Синхронізація».
                                </p>
                            </div>
                            <Button onClick={finishOnboarding} size="lg" className="bg-brand-teal hover:bg-cyan-600">
                                {pilot ? "Відкрити архів" : "Перейти до панелі керування"}
                            </Button>
                        </CardContent>
                    </Card>
                )}
            </div>

            {/* Token Instruction Modal */}
            <CustomsTokenInstructionModal
                isOpen={isTokenModalOpen}
                onClose={() => setIsTokenModalOpen(false)}
            />
        </div>
    );
}
