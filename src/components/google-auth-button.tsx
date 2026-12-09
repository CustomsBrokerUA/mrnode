"use client";

import { GooglePrivacyNotice } from "@/components/google-privacy-notice";
import { Button } from "@/components/ui";
import { startGoogleAuth } from "@/actions/google-auth";

export function GoogleAuthButton({ mode, invite }: { mode: "login" | "register"; invite?: string }) {
    return (
        <form action={startGoogleAuth} className="space-y-3">
            <input name="mode" type="hidden" value={mode} />
            {invite && <input name="invite" type="hidden" value={invite} />}
            <Button variant="outline" type="submit" className="w-full gap-2">
                <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.2 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.21 5.48-4.73 7.18l7.73 6C44.44 38 46.98 31.82 46.98 24.55z"/>
                    <path fill="#FBBC05" d="M10.53 28.59C10.05 27.14 9.77 25.6 9.77 24s.28-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24s.92 7.54 2.56 10.78l7.97-6.19z"/>
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.94-5.8l-7.73-6c-2.15 1.45-4.92 2.3-8.21 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
                </svg>
                {mode === "login" ? "Увійти через Google" : "Продовжити з Google"}
            </Button>
            <GooglePrivacyNotice />
        </form>
    );
}
