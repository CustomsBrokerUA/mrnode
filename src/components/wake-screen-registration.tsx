'use client';
import { useEffect } from 'react';

const ownPath = '/mrnode-wake-sw.js';
export function WakeScreenRegistration({ enabled }: { enabled: boolean }) {
    useEffect(() => {
        if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
        let cancelled = false;
        const configure = async () => {
            try {
                const registrations = await navigator.serviceWorker.getRegistrations();
                if (cancelled) return;
                const own = registrations.find(r => [r.active, r.waiting, r.installing].some(w =>
                    w && new URL(w.scriptURL).origin === location.origin && new URL(w.scriptURL).pathname === ownPath));
                if (!enabled) { if (own) await own.unregister(); return; }
                const overlaps = registrations.some(r => r !== own && (r.scope === location.origin + '/' ||
                    new URL(r.scope).pathname === '/dashboard/' || new URL(r.scope).pathname.startsWith('/dashboard/')));
                if (overlaps) return; // never replace an unrelated worker
                await navigator.serviceWorker.register(ownPath, { scope: '/', updateViaCache: 'none' });
            } catch { /* normal navigation works if service workers are unavailable */ }
        };
        void configure();
        return () => { cancelled = true; };
    }, [enabled]);
    return null;
}
