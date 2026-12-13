'use client';

import { Button, Input, Label } from '@/components/ui';

export function BackgroundSearchForm({ query, onlyFailures, maxLength, clearHref }: {
    query: string; onlyFailures: boolean; maxLength: number; clearHref: string;
}) {
    return (
    <form action="/dashboard/admin/sync#background-health" method="get" className="grid gap-2 sm:max-w-lg">
        <Label htmlFor="background-query">Пошук компанії в автосинхронізації</Label>
        {onlyFailures && <input name="background" type="hidden" value="failures" />}
        <div className="flex flex-wrap items-center gap-2">
            <Input id="background-query" name="backgroundQuery" type="search" defaultValue={query}
                maxLength={maxLength} placeholder="Назва компанії або код" className="min-w-0 grow basis-44" />
            <Button type="submit">Знайти</Button>
            {query && <a className="px-2 py-2 text-sm underline" href={clearHref}>Очистити</a>}
        </div>
    </form>
    );
}
