import { auth } from '@/auth';
import { db } from '@/lib/db';
import { DEMO_EMAIL } from '@/lib/google-auth-policy';

export const ADMIN_EMAIL = 'andrii@brokerua.com';
export const DEMO_ACCESS_ERROR = 'Доступи публічного демоакаунта не можна додавати або вмикати вручну.';

export function isSharedDemoAccount(email: string) {
  return email.trim().toLowerCase() === DEMO_EMAIL;
}

export async function currentAccessAdmin() {
  const user = (await auth())?.user;
  if (!user?.id || user.email !== ADMIN_EMAIL) return null;
  return db.user.findFirst({ where: { id: user.id, email: ADMIN_EMAIL }, select: { id: true } });
}
