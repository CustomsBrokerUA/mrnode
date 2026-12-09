'use server';

import { signIn } from '@/auth';
import { AuthError } from 'next-auth';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { LoginSchema } from '@/schemas';
import { isExpectedAuthReturn } from '@/lib/auth-return-path';
import { db } from '@/lib/db';

export const login = async (values: z.infer<typeof LoginSchema>) => {
    const validatedFields = LoginSchema.safeParse(values);

    if (!validatedFields.success) {
        return { error: "Invalid fields!" };
    }

    const { email, password } = validatedFields.data;

    let redirectPath: "/dashboard" | "/onboarding";
    try {
        // Check if user has a company before redirecting
        const user = await db.user.findUnique({
            where: { email },
            select: {
                companyId: true,
                activeCompanyId: true,
                companies: {
                    select: { id: true },
                    take: 1
                }
            }
        });

        const hasCompany = user?.companyId || user?.activeCompanyId || (user?.companies && user.companies.length > 0);
        redirectPath = hasCompany ? "/dashboard" : "/onboarding";

        const destination = await signIn("credentials", {
            email,
            password,
            redirectTo: redirectPath,
            redirect: false,
        });
        if (!isExpectedAuthReturn(destination, redirectPath)) return { error: "Something went wrong!" };
    } catch (error) {
        if (error instanceof AuthError) {
            switch (error.type) {
                case "CredentialsSignin":
                    return { error: "Invalid credentials!" };
                default:
                    return { error: "Something went wrong!" };
            }
        }
        throw error;
    }

    // Auth.js still sets the session cookie, but its absolute redirect uses AUTH_URL.
    // Navigate within the origin where the browser submitted this form.
    redirect(redirectPath);
};

export const loginAsDemo = async () => {
    try {
        const destination = await signIn("credentials", {
            email: "test@gmail.com",
            password: "123456",
            redirectTo: "/dashboard",
            redirect: false,
        });
        if (!isExpectedAuthReturn(destination, "/dashboard")) return { error: "Демо-доступ тимчасово недоступний." };
    } catch (error) {
        if (error instanceof AuthError) {
            return { error: "Демо-доступ тимчасово недоступний." };
        }
        throw error;
    }
    redirect("/dashboard");
};
