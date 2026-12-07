import 'server-only';
import { auth } from '@/auth';
import { db } from '@/lib/db';

export const PDF_DECLARATION_ID = /^[a-zA-Z0-9-]{1,96}$/;

/** Single read with the access constraint in SQL. Do not use the wider details lookup. */
export async function getDeclarationPdfSource(id: string) {
  if (!PDF_DECLARATION_ID.test(id)) return null;
  const userId = (await auth())?.user?.id;
  if (!userId) return null;

  return db.declaration.findFirst({
    where: {
      id,
      company: {
        isActive: true,
        deletedAt: null,
        userCompanies: { some: { userId, isActive: true, role: { in: ['OWNER', 'MEMBER', 'VIEWER'] } } },
      },
    },
    select: { mrn: true, xmlData: true },
  });
}
