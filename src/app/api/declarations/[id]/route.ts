import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { archiveVisibleDeclaration } from '@/lib/archive-visibility';

export const dynamic = 'force-dynamic';
const privacy = { headers: { 'Cache-Control': 'private, no-store' } };

export async function GET(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { ...privacy, status: 401 });
  }

  const { id } = await ctx.params;

  const declaration = await db.declaration.findFirst({
    where: {
      id,
      ...archiveVisibleDeclaration,
      company: {
        userCompanies: {
          some: {
            isActive: true,
            user: {
              email: session.user.email
            }
          }
        },
        deletedAt: null
      }
    },
    select: {
      id: true,
      xmlData: true
    }
  });

  if (!declaration) {
    return NextResponse.json({ error: 'Not found' }, { ...privacy, status: 404 });
  }

  return NextResponse.json({ id: declaration.id, xmlData: declaration.xmlData }, privacy);
}
