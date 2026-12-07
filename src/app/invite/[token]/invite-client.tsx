"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { acceptInvitation, rejectInvitation, sendInvitationEmailCode } from "@/actions/companies";
import { Button, Card, CardContent, CardHeader, Input, Label } from "@/components/ui";

type InviteData = {
    companyName: string;
    role: string;
    needsEmailCode: boolean;
    mode: "guest" | "recipient" | "other";
};

export function InviteClient({ data, token }: { data: InviteData; token: string }) {
    const router = useRouter();
    const [pending, setPending] = useState(false);
    const [sent, setSent] = useState(false);
    const [done, setDone] = useState(false);
    const [error, setError] = useState("");
    const [code, setCode] = useState("");
    const switchUrl = `/api/auth/signout?callbackUrl=${encodeURIComponent(`/login?invite=${token}`)}`;

    async function run(action: () => Promise<{ error?: string }>, next: () => void) {
        setPending(true);
        setError("");
        try {
            const result = await action();
            if (result.error) setError(result.error);
            else next();
        } catch {
            setError("Не вдалося виконати дію. Спробуйте ще раз.");
        } finally {
            setPending(false);
        }
    }

    function join(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        void run(() => acceptInvitation(token, code, data.needsEmailCode), () => {
            setDone(true);
            router.replace(data.needsEmailCode ? "/dashboard/archive" : "/dashboard/companies");
        });
    }

    return (
        <Card className="w-full max-w-md min-w-0">
            <CardHeader>
                <h1 className="text-2xl font-bold">Запрошення до компанії</h1>
                <p className="break-words text-lg font-medium">{data.companyName}</p>
                <p>Ваша роль: <strong>{data.role === "VIEWER" ? "Переглядач" : "Учасник"}</strong></p>
            </CardHeader>
            <CardContent className="space-y-4">
                {done ? <p role="status">Запрошення прийнято. Відкриваємо кабінет…</p> :
                    data.mode === "guest" && data.needsEmailCode ? (
                        <>
                            <p>Зареєструйтеся або увійдіть із поштою, на яку вас запросили. Токен митниці не потрібен.</p>
                            <div className="grid gap-3 sm:grid-cols-2">
                                <Link className="rounded-md bg-blue-700 px-4 py-3 text-center font-medium text-white" href={`/register?invite=${token}`}>Створити акаунт</Link>
                                <Link className="rounded-md border px-4 py-3 text-center font-medium" href={`/login?invite=${token}`}>Увійти</Link>
                            </div>
                        </>
                    ) : data.mode === "guest" ? (
                        <p>Увійдіть у MRNode і повторно відкрийте це посилання, щоб прийняти запрошення.</p>
                    ) : data.mode === "other" ? (
                        <>
                            <p>Ви увійшли з іншою поштою. Змініть акаунт, щоб прийняти запрошення.</p>
                            <Link className="underline underline-offset-4" href={data.needsEmailCode ? switchUrl : "/api/auth/signout"}>Змінити акаунт</Link>
                        </>
                    ) : (
                        <form onSubmit={join} className="space-y-4">
                            {data.needsEmailCode && (
                                <>
                                    <p>Підтвердьте адресу, на яку вас запросили. Надішлемо туди код, дійсний 15 хвилин.</p>
                                    <Button type="button" variant="outline" disabled={pending}
                                        onClick={() => void run(() => sendInvitationEmailCode(token), () => setSent(true))}>
                                        {sent ? "Надіслати новий код" : "Надіслати код на пошту"}
                                    </Button>
                                    {sent && <p role="status">Код надіслано. Перевірте вхідні та спам.</p>}
                                    <div className="space-y-1">
                                        <Label htmlFor="code">Код із листа</Label>
                                        <Input id="code" value={code} onChange={e => setCode(e.target.value)}
                                            maxLength={24} autoComplete="one-time-code" spellCheck={false}
                                            autoCapitalize="characters" required />
                                    </div>
                                </>
                            )}
                            <div className="flex flex-wrap gap-3">
                                <Button type="submit" disabled={pending || (data.needsEmailCode && !code.trim())}>Прийняти запрошення</Button>
                                {!data.needsEmailCode && <Button type="button" variant="outline" disabled={pending}
                                    onClick={() => void run(() => rejectInvitation(token), () => router.replace("/dashboard/companies"))}>
                                    Відхилити
                                </Button>}
                            </div>
                        </form>
                    )}
                {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
            </CardContent>
        </Card>
    );
}
