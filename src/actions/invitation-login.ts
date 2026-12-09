'use server';

import { signIn } from '@/auth';
import { readCompanyAuthInvite } from '@/lib/invitation-pilot-auth';
import { LoginSchema } from '@/schemas';
import { AuthError } from 'next-auth';
import type { z } from 'zod';

export async function loginForInvitation(values: z.infer<typeof LoginSchema>, invite: unknown) {
    const token = await readCompanyAuthInvite(invite);
    const credentials = LoginSchema.safeParse(values);

    if (!token || !credentials.success) return { error: 'Перевірте запрошення, пошту та пароль.' };

    try {
        await signIn('credentials', { ...credentials.data, redirectTo: `/invite/${token}` });
    } catch (error) {
        if (error instanceof AuthError) {
            return { error: error.type === 'CredentialsSignin'
                ? 'Неправильна пошта або пароль.'
                : 'Не вдалося увійти. Спробуйте ще раз.' };
        }
        throw error;
    }
}
