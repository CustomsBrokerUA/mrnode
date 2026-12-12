import 'server-only';
import type { Prisma } from '@prisma/client';
import { auth } from '@/auth';
import { archiveVisibleDeclaration } from '@/lib/archive-visibility';
import { readLocalAliasTarget } from '@/lib/local-alias-read-pilot';
import { db } from '@/lib/db';

export const PDF_DECLARATION_ID = /^[a-zA-Z0-9-]{1,96}$/;

/** No default, wildcard, sync coupling or fallback. Require one exact company and a UTC expiry. */
function pilotCompanyCode(now: Date): string | null {
  if (process.env.MRNODE_PDF_PILOT_ENABLED !== '1') return null;
  const code = process.env.MRNODE_PDF_PILOT_COMPANY_CODE;
  const until = process.env.MRNODE_PDF_PILOT_UNTIL;
  const utc = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(until ?? '');
  if (!code || code !== code.trim() || !/^(?:\d{8}|\d{10})$/.test(code) || !utc || utc[0] !== until) return null;
  const canonical = `${utc[1]}.${(utc[2] ?? '').padEnd(3, '0')}Z`;
  const expiration = new Date(canonical);
  return Number.isFinite(expiration.getTime()) && expiration.toISOString() === canonical && now < expiration ? code : null;
}

export function isDeclarationPdfRolloutEnabled(): boolean {
  return process.env.MRNODE_PDF_ROLLOUT_ENABLED === '1';
}

async function declarationWhere(id: string): Promise<Prisma.DeclarationWhereInput | null> {
  if (id !== id.trim() || !PDF_DECLARATION_ID.test(id)) return null;
  if (isDeclarationPdfRolloutEnabled()) {
    const user = (await auth())?.user;
    if (!user?.id || !user.email) return null;
    const target=await readLocalAliasTarget(id,{id:user.id,email:user.email});
    return {
      id:target?.id ?? id,
      ...(target?{companyId:target.companyId}:{}),
      ...archiveVisibleDeclaration,
      status: 'CLEARED',
      company: {
        isActive: true,
        deletedAt: null,
        userCompanies: { some: { userId: user.id, isActive: true, user: { email: user.email } } },
      },
    };
  }
  const companyCode = pilotCompanyCode(new Date());
  if (!companyCode) return null;
  const ownerEmail=process.env.MRNODE_PDF_PILOT_OWNER_EMAIL;
  if (!ownerEmail || ownerEmail !== ownerEmail.trim().toLowerCase() || !/^[^\s,@]+@[^\s,@]+\.[^\s,@]+$/.test(ownerEmail)) return null;
  const user=(await auth())?.user;
  if (!user?.id || user.email?.toLowerCase() !== ownerEmail) return null;
  return {
    id,
    ...archiveVisibleDeclaration,
    status: 'CLEARED',
    company: {
      edrpou: companyCode,
      isActive: true,
      deletedAt: null,
      userCompanies: { some: { userId: user.id, isActive: true, role: 'OWNER', user: { email: ownerEmail } } },
    },
  };
}

/** The button uses the identical scope as the download but without loading the XML. */
export async function canDownloadDeclarationPdf(id: string): Promise<boolean> {
  const where = await declarationWhere(id);
  return where ? !!await db.declaration.findFirst({ where: { ...where, xmlData: { not: null } }, select: { id: true } }) : false;
}

/** Single read with the access constraint in SQL. Do not use the wider details lookup. */
export async function getDeclarationPdfSource(id: string) {
  const where = await declarationWhere(id);
  return where ? db.declaration.findFirst({ where, select: { mrn: true, xmlData: true } }) : null;
}
