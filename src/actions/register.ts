'use server';

import bcrypt from 'bcryptjs';
import { db } from '@/lib/db';
import { RegisterSchema } from '@/schemas';
import { z } from 'zod';

export const register = async (values: z.infer<typeof RegisterSchema>) => {
    const validatedFields = RegisterSchema.safeParse(values);

    if (!validatedFields.success) {
        return { error: "Вкажіть дійсну пошту та пароль щонайменше з 6 символів." };
    }

    const { email, password, name } = validatedFields.data;
    const hashedPassword = await bcrypt.hash(password, 10);

    const existingUser = await db.user.findUnique({
        where: { email },
    });

    if (existingUser) {
        return { error: "Ця пошта вже зареєстрована. Увійдіть в акаунт." };
    }

    await db.user.create({
        data: {
            email,
            passwordHash: hashedPassword,
            fullName: name,
        },
    });

    return { success: "Акаунт створено. Переходимо до входу…" };
};
