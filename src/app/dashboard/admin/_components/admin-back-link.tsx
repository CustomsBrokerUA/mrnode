import Link from 'next/link';

export function AdminBackLink() {
  return <Link href="/dashboard/admin" className="inline-flex min-h-11 items-center gap-2 rounded-md px-2 text-sm font-medium text-slate-700 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-brand-teal dark:text-slate-200">
    <span aria-hidden="true">←</span> До адмінпанелі
  </Link>;
}
