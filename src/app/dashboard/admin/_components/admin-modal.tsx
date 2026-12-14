'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';

export function AdminModal({ open, onDismiss, title, busy = false, wide = false, children }: {
  open: boolean;
  onDismiss: () => void;
  title: string;
  busy?: boolean;
  wide?: boolean;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!open || !element) return;
    const opener = document.activeElement;
    element.showModal();
    heading.current?.focus();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [open]);

  return <dialog
    ref={dialog}
    aria-labelledby={titleId}
    onCancel={(event) => {
      event.preventDefault();
      if (!busy) onDismiss();
    }}
    className={`fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-xl backdrop:bg-slate-950/60 sm:p-6 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 ${wide ? 'max-w-4xl' : 'max-w-lg'}`}
  >
    {open && <><h2 id={titleId} ref={heading} tabIndex={-1} className="mb-4 text-lg font-semibold">{title}</h2>{children}</>}
  </dialog>;
}
