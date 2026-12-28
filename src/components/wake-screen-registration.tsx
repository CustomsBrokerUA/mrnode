'use client';
import { useEffect } from 'react';

const ownPath = '/mrnode-wake-sw.js';
const ownScope = '/dashboard';

function isOwnRegistration(registration: ServiceWorkerRegistration) {
    const workers = [registration.active, registration.waiting, registration.installing].filter((worker): worker is ServiceWorker => !!worker);
    return workers.length > 0 && workers.every(worker => {
        const url = new URL(worker.scriptURL);
        return url.origin === location.origin && url.pathname === ownPath;
    });
}
function overlapsDashboard(registration: ServiceWorkerRegistration) {
    const url = new URL(registration.scope);
    // Be conservative about every prefix overlap, including exact /dashboard
    // and a root worker. Never replace a mixed or unrelated registration.
    return url.origin === location.origin &&
        (ownScope.startsWith(url.pathname) || url.pathname.startsWith(ownScope));
}
export function WakeScreenRegistration({ enabled }: { enabled: boolean }) {
    useEffect(() => {
        if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
        let cancelled = false;
        const configure = async () => {
            try {
                const registrations = await navigator.serviceWorker.getRegistrations();
                if (cancelled) return;
                const own = registrations.filter(isOwnRegistration);
                const overlaps = registrations.some(r => !own.includes(r) && overlapsDashboard(r));
                if (!enabled || overlaps) {
                    await Promise.all(own.map(r => r.unregister()));
                    return;
                }
                // Remove only obsolete registrations of this exact worker before
                // narrowing its scope. Backups/API/login navigations stay outside it.
                const desiredScope = new URL(ownScope, location.origin).href;
                await Promise.all(own.filter(r => r.scope !== desiredScope).map(r => r.unregister()));
                if (cancelled) return;
                await navigator.serviceWorker.register(ownPath, { scope: ownScope, updateViaCache: 'none' });
            } catch { /* normal navigation works if service workers are unavailable */ }
        };
        void configure();
        return () => { cancelled = true; };
    }, [enabled]);
    return null;
}
