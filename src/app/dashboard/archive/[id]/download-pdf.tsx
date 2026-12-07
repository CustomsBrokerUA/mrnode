'use client';

import { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui';

export function DownloadDeclarationPdf({id}:{id:string}) {
  const [working,setWorking]=useState(false);
  const [error,setError]=useState('');
  async function download() {
    if (working) return;
    setWorking(true);setError('');
    try {
      const response=await fetch(`/api/archive/pdf/${encodeURIComponent(id)}`,{cache:'no-store'});
      if (!response.ok) {
        const result=await response.json().catch(()=>null);
        throw new Error(typeof result?.error==='string' ? result.error : 'Не вдалося завантажити PDF.');
      }
      if (!response.headers.get('Content-Type')?.startsWith('application/pdf')) throw new Error('Замість PDF отримано інші дані.');
      const displayName=/filename="(MRNode-[A-Za-z0-9._-]+\.pdf)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1];
      const file=URL.createObjectURL(await response.blob());
      const link=document.createElement('a');
      link.href=file;link.download=displayName ?? 'MRNode-declaration.pdf';
      document.body.append(link);
      try { link.click(); } finally { link.remove();window.setTimeout(()=>URL.revokeObjectURL(file),1_000); }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не вдалося завантажити PDF.');
    } finally {
      setWorking(false);
    }
  }
  return <div className="min-w-0">
    <Button type="button" variant="outline" size="sm" onClick={() => void download()} disabled={working} aria-busy={working}
      className="gap-2 whitespace-nowrap">
      {working ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true"/> : <Download className="h-4 w-4" aria-hidden="true"/>}
      {working ? 'Формую PDF…' : 'Завантажити PDF'}
    </Button>
    {error && <p role="alert" className="mt-1 max-w-xs break-words text-sm text-red-700">{error}</p>}
  </div>;
}
