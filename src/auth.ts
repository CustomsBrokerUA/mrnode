import NextAuth from "next-auth";
import { PrismaAdapter } from "@auth/prisma-adapter";
import { db } from "@/lib/db";
import { authConfig } from "./auth.config";
import Google from "next-auth/providers/google";
import { googleAuthConfig, googleErrorPath } from "@/lib/google-auth-policy";
import { applyGoogleIdentity, googleAuthAdapter, googleIntentContext } from "@/lib/google-auth";
import Credentials from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { sessionVersionMatches } from "@/lib/session-version";

const google = googleAuthConfig();

export const { handlers, auth, signIn, signOut } = NextAuth({
    trustHost: process.env.AUTH_TRUST_HOST === "true" || process.env.NODE_ENV === "production",
    ...authConfig,
    adapter: google ? googleAuthAdapter(PrismaAdapter(db)) : PrismaAdapter(db),
    session: { strategy: "jwt" },
    callbacks: {
        async signIn({ account, profile }) {
            if (account?.provider !== "google") return true;
            const intent = googleIntentContext.getStore();
            const currentGoogle = googleAuthConfig();
            if (!intent || !currentGoogle) return false;
            const activeUserId = (await auth())?.user?.id;
            const result = await applyGoogleIdentity(intent, profile, account.providerAccountId, activeUserId, currentGoogle.pilotEmail, currentGoogle.adminPilotUserId, currentGoogle);
            return result.ok || googleErrorPath(intent.mode, result.code, intent.invite);
        },
        async jwt({ token, user, account }) {
            if (account?.provider === "google") {
                const currentGoogle = googleAuthConfig();
                if (!currentGoogle || !user?.id) return null;
                if (user.id === currentGoogle.adminPilotUserId) {
                    if (currentGoogle.adminOwnerLogin) token.googleAdminOwnerLogin = true;
                    else token.googleAdminPilotUntil = currentGoogle.adminPilotUntil;
                }
            }
            if (token.googleAdminOwnerLogin === true) {
                const currentGoogle = googleAuthConfig();
                const ownerId = user?.id ?? token.sub;
                if (!ownerId || !currentGoogle?.adminOwnerLogin || currentGoogle.adminPilotUserId !== ownerId) return null;
                const currentLink = await db.googleIdentity.findUnique({ where: { userId: ownerId }, select: { userId: true } });
                if (!currentLink) return null;
            }
            if (token.googleAdminPilotUntil !== undefined) {
                const currentGoogle = googleAuthConfig();
                if (!currentGoogle || currentGoogle.adminPilotUserId !== token.sub ||
                    currentGoogle.adminPilotUntil !== token.googleAdminPilotUntil) return null;
            }
            // Отримати userId з token або user (завжди перевіряти актуальність)
            const userId = user?.id || token.sub;
            if (!userId) return null;

            // Завжди брати актуальні дані з БД (не кешувати в токені)
            // Це забезпечує актуальність activeCompanyId навіть після зміни на іншій вкладці
            const dbUser = await db.user.findUnique({
                where: { id: userId },
                select: { 
                    sessionVersion: true,
                    recoveryLockedAt: true,
                    companyId: true, // Deprecated: залишено для зворотної сумісності
                    activeCompanyId: true,
                    companies: {
                        where: { isActive: true },
                        select: { 
                            companyId: true, 
                            role: true,
                            company: {
                                select: {
                                    deletedAt: true,
                                }
                            }
                        }
                    }
                }
            });
            
            // Use the credential version captured at password verification, not a
            // newly read version, so an in-flight sign-in with the old password
            // cannot survive a concurrent reset. Do not include it in the UI session.
            if (!dbUser || dbUser.recoveryLockedAt != null || !sessionVersionMatches(dbUser.sessionVersion, user ? user.sessionVersion : token.sessionVersion)) return null;
            token.sessionVersion = dbUser.sessionVersion;

            // Legacy support
            token.companyId = dbUser?.companyId || null;
            
            // New multi-company support - завжди брати з БД для актуальності
            token.activeCompanyId = dbUser?.activeCompanyId || null;
            
            // Filter out deleted companies
            const activeCompanies = dbUser?.companies
                .filter(uc => !uc.company.deletedAt)
                .map(uc => ({
                    companyId: uc.companyId,
                    role: uc.role,
                })) || [];
            
            token.companies = activeCompanies;
            
            // Якщо активна компанія видалена/недоступна - переключити на першу доступну
            if (token.activeCompanyId && !activeCompanies.some(c => c.companyId === token.activeCompanyId)) {
                const fallbackCompanyId = activeCompanies[0]?.companyId || null;
                token.activeCompanyId = fallbackCompanyId;

                // Оновити в БД
                await db.user.update({
                    where: { id: userId },
                    data: { activeCompanyId: fallbackCompanyId },
                });
            }
            
            return token;
        },
        async session({ session, token }) {
            // Add company data to session for client-side access
            if (session.user) {
                // Add user ID to session
                session.user.id = token.sub as string;
                
                // Legacy support
                session.user.companyId = token.companyId as string | null;
                
                // New multi-company support
                session.user.activeCompanyId = token.activeCompanyId as string | null;
                session.user.companies = token.companies as Array<{
                    companyId: string;
                    role: string;
                }>;
            }
            return session;
        }
    },
    providers: [
        ...(google ? [Google({ clientId: google.clientId, clientSecret: google.clientSecret, checks: ["pkce", "state", "nonce"],
            authorization: { params: { scope: "openid email profile" } } })] : []),
        Credentials({
            credentials: {
                email: { label: "Email", type: "email" },
                password: { label: "Password", type: "password" }
            },
            authorize: async (credentials) => {
                const parsedCredentials = z
                    .object({ email: z.string().email(), password: z.string().min(6) })
                    .safeParse(credentials);

                if (parsedCredentials.success) {
                    const { email, password } = parsedCredentials.data;
                    const user = await db.user.findUnique({ where: { email } }) ??
                        (email !== email.toLowerCase()
                            ? await db.user.findUnique({ where: { email: email.toLowerCase() } })
                            : null);

                    if (!user?.passwordHash || user.recoveryLockedAt != null) return null;

                    const passwordsMatch = await bcrypt.compare(password, user.passwordHash);
                    if (passwordsMatch) return { id: user.id, email: user.email, name: user.fullName, sessionVersion: user.sessionVersion };
                }

                console.log("Invalid credentials");
                return null;
            }
        })
    ],
});
