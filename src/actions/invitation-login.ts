'use server';

import { signIn } from '@/auth';
import { readCompanyAuthInvite } from '@/lib/invitation-pilot-auth';
import { isExpectedAuthReturn } from '@/lib/auth-return-path';
import { LoginSchema } from '@/schemas';
import { AuthError } from 'next-auth';
import { redirect } from 'next/navigation';
import type { z } from 'zod';

export async function loginForInvitation(values: z.infer<typeof LoginSchema>, invite: unknown) {
    const token = await readCompanyAuthInvite(invite);
    const credentials = LoginSchema.safeParse(values);

    if (!token || !credentials.success) return { error: 'Перевірте запрошення, пошту та пароль.' };

    const redirectPath = `/invite/${token}`;
    try {
        const destination = await signIn('credentials', { ...credentials.data, redirectTo: redirectPath, redirect: false });
        if (!isExpectedAuthReturn(destination, redirectPath)) return { error: 'Не вдалося увійти. Спробуйте ще раз.' };
    } catch (error) {
        if (error instanceof AuthError) {
            return { error: error.type === 'CredentialsSignin'
                ? 'Неправильна пошта або пароль.'
                : 'Не вдалося увійти. Спробуйте ще раз.' };
        }
        throw error;
    }
    redirect(redirectPath);
}
