import { DEMO_EMAIL, isGoogleAdminAccount } from "@/lib/google-auth-policy";

type Account = { email: string; role: string };
type SettingsCapabilities = { enabled: boolean; linked: boolean; hasPassword: boolean };

// This is a conservative display rule, not evidence that a Google identity
// exists or will return this address. In particular do not rewrite dots,
// accept aliases, check DNS, or try any directory or OAuth lookup.
const plainGmail = /^[a-z0-9]+(?:\.[a-z0-9]+)*@gmail\.com$/;

export function accountSecurityRecommendation(user: Account, { enabled, linked, hasPassword }: SettingsCapabilities) {
    if (!enabled || linked === hasPassword || user.email.toLowerCase() === DEMO_EMAIL || isGoogleAdminAccount(user)) return null;
    if (linked) return "password";

    const normalizedEmail = user.email.trim().toLowerCase();
    const localLength = normalizedEmail.indexOf("@");
    return localLength >= 6 && localLength <= 30 && plainGmail.test(normalizedEmail) ? "google" : null;
}

export type AccountSecuritySuggestion = NonNullable<ReturnType<typeof accountSecurityRecommendation>>;
