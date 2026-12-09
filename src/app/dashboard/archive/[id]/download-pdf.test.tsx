import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DownloadDeclarationPdf } from './download-pdf';

afterEach(()=>{cleanup();vi.unstubAllGlobals()});

it('surfaces an incomplete archive response without navigating away',async()=>{
  const f=vi.fn().mockResolvedValue({ok:false,json:async()=>({error:'Потрібні повні дані декларації.'})});
  vi.stubGlobal('fetch',f);
  render(<DownloadDeclarationPdf id="id-123"/>);
  fireEvent.click(screen.getByRole('button',{name:'Завантажити PDF'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('Потрібні повні дані декларації.');
  expect(f).toHaveBeenCalledWith('/api/archive/pdf/id-123',{cache:'no-store'});
  expect(screen.getByRole('button',{name:'Завантажити PDF'})).toBeEnabled();
});
