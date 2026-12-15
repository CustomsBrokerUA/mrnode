"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function RefreshOnGoogleReturn() {
    const router = useRouter();
    useEffect(() => {
        let wasHidden = document.visibilityState === "hidden";
        let pendingFrame: number | null = null;
        const refreshSession = () => {
            if (pendingFrame !== null) return;
            pendingFrame = window.requestAnimationFrame(() => {
                pendingFrame = null;
                // The server, not the browser, decides whether the session is valid.
                router.refresh();
            });
        };
        const onPageShow = (event: PageTransitionEvent) => {
            if (event.persisted) refreshSession();
        };
        const onVisibilityChange = () => {
            if (document.visibilityState === "hidden") wasHidden = true;
            else if (wasHidden) {
                wasHidden = false;
                refreshSession();
            }
        };
        window.addEventListener("pageshow", onPageShow);
        document.addEventListener("visibilitychange", onVisibilityChange);
        return () => {
            window.removeEventListener("pageshow", onPageShow);
            document.removeEventListener("visibilitychange", onVisibilityChange);
            if (pendingFrame !== null) window.cancelAnimationFrame(pendingFrame);
        };
    }, [router]);
    return null;
}
