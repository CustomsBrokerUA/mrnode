'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { X } from 'lucide-react';
import { lockDialogBackground } from '@/lib/dialog-scroll-lock';
import styles from './workspace-mobile.module.css';

// One scroll surface with browser-managed modal focus and Escape.
export function MobileWorkspaceSheet({
    open, onClose, title, children, footer, placement = 'bottom',
}: {
    open: boolean;
    onClose: () => void;
    title: string;
    children: ReactNode;
    footer?: ReactNode;
    placement?: 'bottom' | 'responsive';
}) {
    const id = useId();
    const dialog = useRef<HTMLDialogElement>(null);
    const closeButton = useRef<HTMLButtonElement>(null);
    const onCloseRef = useRef(onClose);
    const pathname = usePathname();
    const previousPath = useRef(pathname);
    const pointerBackdrop = useRef(false);
    onCloseRef.current = onClose;

    useEffect(() => {
        if (pathname !== previousPath.current) onCloseRef.current();
        previousPath.current = pathname;
    }, [pathname]);

    useEffect(() => {
        if (!open) return;
        const el = dialog.current;
        if (!el) return;
        const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const unlock = lockDialogBackground();
        if (!el.open) {
            if (typeof el.showModal === 'function') el.showModal();
            else el.open = true; // jsdom / browsers without the native method
        }
        closeButton.current?.focus({ preventScroll: true });
        return () => {
            unlock();
            if (el.open) {
                if (typeof el.close === 'function') el.close();
                else el.open = false;
            }
            if (trigger?.isConnected) trigger.focus({ preventScroll: true });
        };
    }, [open]);

    return (
        <dialog ref={dialog} aria-labelledby={id} aria-modal="true" className={placement === 'responsive' ? `${styles.sheet} ${styles.responsiveSheet}` : styles.sheet}
            onCancel={event => { event.preventDefault(); onClose(); }}
            onPointerDown={event => { pointerBackdrop.current = event.target === event.currentTarget; }}
            onClick={event => {
                if (pointerBackdrop.current && event.target === event.currentTarget) onClose();
                pointerBackdrop.current = false;
            }}>
            {open && <section className={styles.sheetFrame}>
                <header className={styles.sheetHeader}>
                    <h2 id={id}>{title}</h2>
                    <button ref={closeButton} type="button" className={styles.sheetClose} aria-label="Закрити панель" onClick={onClose}>
                        <X size={20} aria-hidden="true" />
                    </button>
                </header>
                <div className={styles.sheetBody}>{children}</div>
                {footer && <footer className={styles.sheetFooter}>{footer}</footer>}
            </section>}
        </dialog>
    );
}
