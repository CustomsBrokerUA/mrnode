'use client';

import React, { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
    Button,
    Input,
    Card,
    CardContent,
    CardHeader,
    CardTitle,
    CardDescription,
    Label,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter
} from "@/components/ui";
import { AlertTriangle, Trash2, Eye, EyeOff, Loader2 } from "lucide-react";
import { deleteAccount, getAccountDeletionImpact } from "@/actions/user";
import { logout } from "@/actions/logout";

export function DeleteAccountSection() {
    const router = useRouter();
    const [isPending, startTransition] = useTransition();
    const [isOpen, setIsOpen] = useState(false);

    const [password, setPassword] = useState("");
    const [showPassword, setShowPassword] = useState(false);
    const [deleteData, setDeleteData] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const [impact, setImpact] = useState<Awaited<ReturnType<typeof getAccountDeletionImpact>> | null>(null);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (!isOpen) return;
        let current = true;
        void getAccountDeletionImpact().then(
            (value) => { if (current) setImpact(value); },
            () => { if (current) setImpact({ ok: false }); },
        );
        return () => { current = false; };
    }, [isOpen, attempt]);

    const closeDialog = () => {
        if (isPending) return;
        setIsOpen(false);
        setPassword("");
        setShowPassword(false);
        setDeleteData(false);
        setError(null);
        setImpact(null);
    };

    const handleDelete = () => {
        if (!impact?.ok || !password || isPending) return;
        setError(null);
        startTransition(async () => {
            const formData = new FormData();
            formData.append("password", password);
            formData.append("deleteData", deleteData.toString());

            const unknownResult = "Не вдалося підтвердити результат видалення. Оновіть сторінку.";
            let result: Awaited<ReturnType<typeof deleteAccount>>;
            try {
                result = await deleteAccount(formData);
            } catch {
                setError(unknownResult);
                return;
            }
            if (!result?.success) {
                setError(result?.error || unknownResult);
                return;
            }
            setIsOpen(false);
            await logout();
            router.push("/");
        });
    };

    return (
        <Card className="border-red-200 dark:border-red-900/30">
            <CardHeader>
                <CardTitle className="text-red-600 dark:text-red-400 flex items-center gap-2 text-lg">
                    <Trash2 className="w-5 h-5" />
                    Видалення облікового запису
                </CardTitle>
                <CardDescription>
                    Повне видалення вашого профілю та доступу до системи
                </CardDescription>
            </CardHeader>
            <CardContent>
                <div className="bg-red-50 dark:bg-red-900/10 border border-red-100 dark:border-red-900/20 rounded-xl p-4 mb-6">
                    <div className="flex gap-3 text-red-700 dark:text-red-400">
                        <AlertTriangle className="w-5 h-5 flex-shrink-0" />
                        <div className="text-sm">
                            <p className="font-bold mb-1">Увага! Ця дія є незворотною.</p>
                            <p>Ви втратите профіль і доступ до компаній. Перед підтвердженням ви побачите, що буде з компаніями та їхніми деклараціями.</p>
                        </div>
                    </div>
                </div>

                <Button
                    variant="outline"
                    className="w-full sm:w-auto text-red-600 border-red-200 hover:bg-red-50 dark:hover:bg-red-900/10 dark:border-red-900/30 focus:ring-red-500"
                    onClick={() => setIsOpen(true)}
                >
                    Видалити акаунт
                </Button>

                <Dialog open={isOpen} onOpenChange={closeDialog}>
                    <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto p-4 sm:p-6">
                        <DialogHeader>
                            <DialogTitle>
                                <span className="text-red-600">Підтвердження видалення</span>
                            </DialogTitle>
                        </DialogHeader>

                        <div className="space-y-4">
                            <div className="space-y-2 text-sm text-slate-700 dark:text-slate-200">
                                <p>Буде видалено ваш профіль і налаштування. Ви втратите доступ до всіх компаній.</p>
                                <p>За замовчуванням компанії та їхні декларації залишаться в MRNode. Компанії з іншим власником не видаляються за жодного з варіантів.</p>
                            </div>
                            {impact === null ? (
                                <p role="status" className="text-sm text-slate-500">Перевіряємо, які компанії це зачепить…</p>
                            ) : !impact.ok ? (
                                <div className="space-y-2">
                                    <p role="alert" className="text-sm text-red-600 dark:text-red-400">Не вдалося перевірити наслідки видалення.</p>
                                    <Button variant="outline" onClick={() => { setImpact(null); setAttempt(n => n + 1); }}>Спробувати ще раз</Button>
                                </div>
                            ) : impact.soleOwnerCount > 0 ? (
                                <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-800 dark:bg-slate-950">
                                    <p>Компаній, де ви є єдиним власником: <strong>{impact.soleOwnerCount}</strong>.</p>
                                    {!deleteData && <p>Якщо залишити ці компанії, вони залишаться без власника в MRNode.</p>}
                                    <label className="flex cursor-pointer items-start gap-2">
                                        <input type="checkbox" checked={deleteData} disabled={isPending}
                                            onChange={(event) => setDeleteData(event.target.checked)}
                                            className="mt-0.5 size-4 shrink-0 rounded border-slate-300" />
                                        <span className="font-semibold">Також видалити компанії, де я є єдиним власником, та їхні декларації</span>
                                    </label>
                                    {deleteData && <p className="text-red-700 dark:text-red-400">Дані цих компаній стануть недоступними й іншим учасникам. Під час підтвердження MRNode перевірить власників ще раз.</p>}
                                </div>
                            ) : (
                                <p className="text-sm text-slate-700 dark:text-slate-200">Ви не є єдиним власником жодної компанії. Жодна компанія або декларація не буде видалена.</p>
                            )}

                            <div className="space-y-2">
                                <Label htmlFor="confirm-password">Введіть пароль для підтвердження</Label>
                                <div className="relative">
                                    <Input
                                        id="confirm-password"
                                        type={showPassword ? "text" : "password"}
                                        value={password}
                                        onChange={(e) => setPassword(e.target.value)}
                                        placeholder="Пароль"
                                        autoComplete="current-password"
                                        disabled={!impact?.ok || isPending}
                                        className="pr-10"
                                    />
                                    <button
                                        type="button"
                                        aria-label={showPassword ? "Приховати пароль" : "Показати пароль"}
                                        onClick={() => setShowPassword(!showPassword)}
                                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                                    >
                                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                                    </button>
                                </div>
                                {error && <p role="alert" className="text-xs font-medium text-red-500 mt-1">{error}</p>}
                            </div>
                        </div>

                        <DialogFooter className="flex-col-reverse gap-2 space-x-0 sm:flex-row">
                            <Button variant="outline" onClick={closeDialog} disabled={isPending}>
                                Скасувати
                            </Button>
                            <Button
                                variant="primary"
                                className="bg-red-600 hover:bg-red-700 border-none"
                                onClick={handleDelete}
                                disabled={!impact?.ok || !password || isPending}
                            >
                                {isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Trash2 className="w-4 h-4 mr-2" />}
                                {deleteData ? "Видалити акаунт і компанії" : "Видалити лише акаунт"}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </CardContent>
        </Card>
    );
}
