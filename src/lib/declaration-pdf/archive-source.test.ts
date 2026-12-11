// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const fakes = vi.hoisted(() => ({ auth: vi.fn(), lookup: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/auth', () => ({ auth: fakes.auth }));
vi.mock('@/lib/db', () => ({ db: { declaration: { findFirst: fakes.lookup } } }));
import { archiveVisibleDeclaration } from '../archive-visibility';
import { canDownloadDeclarationPdf, getDeclarationPdfSource } from './archive-source';

const companyCode = '0000000123';
const email='owner@example.invalid';
const eligible = {
  id: 'declaration-123', status: 'CLEARED', ...archiveVisibleDeclaration,
  company: {
    edrpou: companyCode, isActive: true, deletedAt: null,
    userCompanies: { some: { userId: 'owner-id', isActive: true, role: 'OWNER', user: {email} } },
  },
};

describe('Single-company PDF pilot', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(new Date('2026-12-07T12:00:00Z'));
    vi.stubEnv('MRNODE_PDF_PILOT_ENABLED','1');
    vi.stubEnv('MRNODE_PDF_PILOT_OWNER_EMAIL',email);
    vi.stubEnv('MRNODE_PDF_PILOT_COMPANY_CODE',companyCode);
    vi.stubEnv('MRNODE_PDF_PILOT_UNTIL','2026-12-08T12:00:00Z');
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.resetAllMocks(); });

  it.each([
    ['MRNODE_PDF_PILOT_ENABLED',undefined],['MRNODE_PDF_PILOT_ENABLED','0'],
    ['MRNODE_PDF_PILOT_OWNER_EMAIL',undefined],['MRNODE_PDF_PILOT_OWNER_EMAIL','owner@example.invalid,other@example.invalid'],
    ['MRNODE_PDF_PILOT_COMPANY_CODE',undefined],['MRNODE_PDF_PILOT_COMPANY_CODE','12345678,12345679'],
    ['MRNODE_PDF_PILOT_COMPANY_CODE','123456789'],['MRNODE_PDF_PILOT_COMPANY_CODE','12345678\n'],['MRNODE_PDF_PILOT_UNTIL',undefined],
    ['MRNODE_PDF_PILOT_UNTIL','2026-12-07T12:00:00Z'],['MRNODE_PDF_PILOT_UNTIL','2026-02-31T12:00:00Z'],
  ])('returns no button or bytes before reading auth or XML if %s is %s',async (key,value)=>{
    vi.stubEnv(key,value);
    expect(await canDownloadDeclarationPdf('declaration-123')).toBe(false);
    expect(await getDeclarationPdfSource('declaration-123')).toBeNull();
    expect(fakes.auth).not.toHaveBeenCalled();
    expect(fakes.lookup).not.toHaveBeenCalled();
  });
  it('rejects invalid identifiers before reading auth or data', async () => {
    expect(await getDeclarationPdfSource('../another')).toBeNull();
    expect(fakes.auth).not.toHaveBeenCalled();
    expect(fakes.lookup).not.toHaveBeenCalled();
  });
  it('does not query the archive without an account ID', async () => {
    fakes.auth.mockResolvedValue({ user: { email: 'example@example.invalid' } });
    expect(await getDeclarationPdfSource('declaration-123')).toBeNull();
    expect(fakes.lookup).not.toHaveBeenCalled();
  });
  it('does not query the archive for another account even if it is also a company owner',async()=>{
    fakes.auth.mockResolvedValue({user:{id:'different-owner',email:'another@example.invalid'}});
    expect(await canDownloadDeclarationPdf('declaration-123')).toBe(false);
    expect(await getDeclarationPdfSource('declaration-123')).toBeNull();
    expect(fakes.lookup).not.toHaveBeenCalled();
  });
  it('uses the same exact company, finalized status and active owner in both lookups', async () => {
    fakes.auth.mockResolvedValue({ user: { id: 'owner-id', email } });
    fakes.lookup.mockResolvedValueOnce({id: 'declaration-123'})
      .mockResolvedValueOnce({mrn:'MRN',xmlData:'XML'})
      .mockResolvedValueOnce(null);
    expect(await canDownloadDeclarationPdf('declaration-123')).toBe(true);
    expect(await getDeclarationPdfSource('declaration-123')).toEqual({mrn:'MRN',xmlData:'XML'});
    expect(await getDeclarationPdfSource('outside-company')).toBeNull();
    expect(fakes.lookup).toHaveBeenNthCalledWith(1,{where:{...eligible,xmlData:{not:null}},select:{id:true}});
    expect(fakes.lookup).toHaveBeenNthCalledWith(2,{where:eligible,select:{mrn:true,xmlData:true}});
    expect(fakes.lookup).toHaveBeenNthCalledWith(3,{where:{...eligible,id:'outside-company'},select:{mrn:true,xmlData:true}});
  });
});

describe('independent PDF rollout', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });
  it('requires an active membership even when the company is not the active selection', async () => {
    vi.stubEnv('MRNODE_PDF_ROLLOUT_ENABLED', '1');
    vi.stubEnv('MRNODE_PDF_PILOT_ENABLED', '0');
    fakes.auth.mockResolvedValue({ user: { id: 'reader-id', email: 'reader@example.invalid' } });
    fakes.lookup.mockResolvedValueOnce({ id: 'declaration-123' }).mockResolvedValueOnce(null);
    expect(await canDownloadDeclarationPdf('declaration-123')).toBe(true);
    expect(await getDeclarationPdfSource('declaration-123')).toBeNull();
    const where = {
      id: 'declaration-123', status: 'CLEARED', ...archiveVisibleDeclaration,
      company: { isActive: true, deletedAt: null,
        userCompanies: { some: { isActive: true, userId: 'reader-id', user: { email: 'reader@example.invalid' } } } },
    };
    expect(fakes.lookup).toHaveBeenNthCalledWith(1, { where: { ...where, xmlData: { not: null } }, select: { id: true } });
    expect(fakes.lookup).toHaveBeenNthCalledWith(2, { where, select: { mrn: true, xmlData: true } });
  });

  it('never reads a declaration for an anonymous viewer', async () => {
    vi.stubEnv('MRNODE_PDF_ROLLOUT_ENABLED', '1');
    fakes.auth.mockResolvedValue(null);
    expect(await canDownloadDeclarationPdf('declaration-123')).toBe(false);
    expect(await getDeclarationPdfSource('declaration-123')).toBeNull();
    expect(fakes.lookup).not.toHaveBeenCalled();
  });
});
