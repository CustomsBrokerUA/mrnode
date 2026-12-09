"use client";

import Link from "next/link";
import { GooglePrivacyNotice } from "@/components/google-privacy-notice";
import { startGoogleAuth } from "@/actions/google-auth";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Label, PasswordInput } from "@/components/ui";

export function GoogleAccountSection({ enabled, linked, hasPassword, message }: {
    enabled: boolean; linked: boolean; hasPassword: boolean; message: string | null;
}) {
    if (!enabled && !linked) return null;
    return (
        <Card id="google-account">
            <CardHeader>
                <CardTitle>Вхід через Google</CardTitle>
                <CardDescription>{linked ? "До цього акаунта MRNode підключено Google." :
                    "Підключіть свій Google-акаунт, щоб надалі входити без пароля MRNode."}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
                <GooglePrivacyNotice />
                {message && <p role="status" className="text-sm">{message}</p>}
                {enabled && !linked && hasPassword && (
                    <form action={startGoogleAuth} className="max-w-sm space-y-3">
                        <input type="hidden" name="mode" value="link" />
                        <Label htmlFor="google-confirm-password">Поточний пароль MRNode</Label>
                        <PasswordInput id="google-confirm-password" name="currentPassword" autoComplete="current-password" minLength={6} maxLength={72} required />
                        <Button type="submit" variant="outline" className="w-full sm:w-auto">Підключити Google</Button>
                    </form>
                )}
                {enabled && linked && !hasPassword && (
                    <form action={startGoogleAuth} className="max-w-sm space-y-3">
                        <input type="hidden" name="mode" value="password" />
                        <p className="text-sm text-slate-600 dark:text-slate-300">Створіть пароль, якщо хочете мати запасний спосіб входу або підтвердити видалення профілю. Для цього підтвердьте той самий Google-акаунт.</p>
                        <Label htmlFor="google-new-password">Новий пароль MRNode</Label>
                        <PasswordInput id="google-new-password" name="newPassword" autoComplete="new-password" minLength={6} maxLength={72} required />
                        <Label htmlFor="google-repeat-password">Повторіть пароль</Label>
                        <PasswordInput id="google-repeat-password" name="confirmPassword" autoComplete="new-password" minLength={6} maxLength={72} required />
                        <Button type="submit" variant="outline" className="w-full sm:w-auto">Підтвердити через Google</Button>
                    </form>
                )}
                {!enabled && linked && !hasPassword && <p className="text-sm">Вхід через Google тимчасово недоступний. <Link href="/privacy" className="underline">Як зв’язатися з підтримкою</Link></p>}
            </CardContent>
        </Card>
    );
}
