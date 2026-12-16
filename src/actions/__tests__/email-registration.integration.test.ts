// @vitest-environment node
// Run explicitly against a freshly migrated, disposable PostgreSQL database.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), revalidatePath: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/auth', () => ({ auth: mocks.auth }));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

const configured = process.env.MRNODE_OTP_TEST_ISOLATED === '1';
if (configured && !/^postgresql:\/\/otptest@127\.0\.0\.1:\d+\/postgres$/.test(process.env.DATABASE_URL ?? '')) {
    throw new Error('Use only an isolated local test database and otptest user.');
}

describe.skipIf(!configured)('email confirmation using the registration and invitation actions', () => {
    let db: typeof import('@/lib/db').db;
    let reg: typeof import('@/actions/register');
    let inv: typeof import('@/actions/companies');
    let companyId: string;
    let operator: string;
    let mailbox: { to: string[]; subject: string; text: string }[];
    const password = 'isolated-test-password';
    const prefix = randomUUID().slice(0, 8);
    const address = (name: string) => `${prefix}-${name}@example.invalid`;
    const take = (email: string) => {
        const message = mailbox.filter(x => x.to[0] === email).at(-1);
        expect(message?.text).toMatch(/Ваш код підтвердження: \d{6}\n/);
        return message!.text.match(/Ваш код підтвердження: (\d{6})\n/)![1];
    };
    const wrong = (correct: string) => correct === '000000' ? '000001' : '000000';

    beforeAll(async () => {
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED', '1');
        vi.stubEnv('MRNODE_INVITE_EMAIL_VERIFICATION_ENABLED', '1');
        vi.stubEnv('MRNODE_REGISTRATION_EMAIL_VERIFICATION_ENABLED', '1');
        vi.stubEnv('MRNODE_EMAIL_CODE_SECRET', 'test-only-signing-secret-with-at-least-32-bytes');
        vi.stubEnv('MRNODE_INVITE_MAIL_KEY', 'isolated-stub-only');
        vi.stubEnv('MRNODE_INVITE_MAIL_FROM', 'noreply@example.invalid');
        ({ db } = await import('@/lib/db'));
        reg = await import('@/actions/register');
        inv = await import('@/actions/companies');
        ({ id: companyId } = await db.company.create({ data: { name: 'OTP isolation fixture', edrpou: prefix } }));
        ({ id: operator } = await db.user.create({ data: { email: address('owner'), passwordHash: 'unused' } }));
    });
    beforeEach(async () => {
        mocks.auth.mockReset();
        mailbox = [];
        vi.stubGlobal('fetch', vi.fn(async (url, options) => {
            if (url !== 'https://api.resend.com/emails') throw new Error('Unexpected outbound request');
            mailbox.push(JSON.parse(options.body));
            return { ok: true };
        }));
    });
    afterAll(async () => {
        await db?.$disconnect();
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
    });

    async function invitation(email: string, targetUserId?: string) {
        return db.companyInvitation.create({ data: {
            email, targetUserId, companyId, invitedBy: operator, token: randomBytes(32).toString('hex'),
            role: 'VIEWER', requiresEmailConfirmation: true, expiresAt: new Date(Date.now() + 3_600_000),
        } });
    }

    it('classifies inbox before pagination, keeps dismissed invites actionable in history and scopes all actions to the recipient', async () => {
        const bell = await import('@/actions/notifications');
        const email = address('bell');
        const { id: recipient } = await db.user.create({ data: { email, passwordHash: 'unused' } });
        const { id: another } = await db.user.create({ data: { email: address('not-bell'), passwordHash: 'unused' } });
        mocks.auth.mockResolvedValue({ user: { id: recipient, email } });
        const expiresAt = new Date(Date.now() + 3_600_000);
        const pending = await db.companyInvitation.create({ data: {
            email, targetUserId: recipient, companyId, invitedBy: operator, token: randomBytes(32).toString('hex'),
            role: 'VIEWER', expiresAt,
        } });
        const expired = await db.companyInvitation.create({ data: {
            email, targetUserId: recipient, companyId, invitedBy: operator, token: randomBytes(32).toString('hex'),
            role: 'VIEWER', expiresAt: new Date(0),
        } });
        const secure = await invitation(email, recipient);
        const cancelled = await db.companyInvitation.create({ data: {
            email, targetUserId: recipient, companyId, invitedBy: operator, token: randomBytes(32).toString('hex'),
            role: 'VIEWER', expiresAt, status: 'CANCELLED',
        } });
        const put = (title: string, invite: { id: string; token: string }, createdAt: Date = new Date()) =>
            db.notification.create({ data: { title, message: title, userId: recipient, createdAt,
                type: 'COMPANY_INVITE', data: { invitationId: invite.id, token: invite.token } } });
        const current = await put('Тестове активне запрошення', pending, new Date('2020-01-01Z'));
        const safe = await put('Історичне захищене запрошення', secure);
        const old = await put('Прострочене запрошення', expired);
        const stopped = await put('Скасоване запрошення', cancelled);
        const foreign = await db.notification.create({ data: { title: 'Інший отримувач', message: '', type: 'NOTICE', userId: another } });
        await db.notification.createMany({ data: Array.from({ length: 21 }, (_, n) => ({
            userId: recipient, type: 'NOTICE', title: 'Звичайне сповіщення ' + n, message: '', createdAt: new Date(),
        })) });
        let first = await bell.getUserNotifications();
        expect(first).toMatchObject({ unreadCount: 22, hasMore: true });
        expect('notifications' in first && first.notifications).toHaveLength(20);
        const second = await bell.getUserNotifications('inbox', 2);
        expect(second).toMatchObject({ unreadCount: 22, hasMore: false,
            notifications: expect.arrayContaining([expect.objectContaining({ id: current.id, status: 'pending' })]) });
        expect(JSON.stringify(second)).not.toContain(pending.token);

        expect(await bell.respondToNotificationInvitation(old.id, 'accept')).toHaveProperty('error');
        expect(await bell.respondToNotificationInvitation(stopped.id, 'reject')).toHaveProperty('error');
        expect(await bell.respondToNotificationInvitation(safe.id, 'accept')).toHaveProperty('error');
        expect(await bell.dismissNotification(foreign.id)).toHaveProperty('error');
        expect(await bell.markNotificationAsRead(foreign.id)).toHaveProperty('error');
        expect(await bell.markNotificationAsRead(current.id)).toEqual({ success: true });
        expect(await bell.getUserNotifications('inbox', 2)).toMatchObject({ unreadCount: 21,
            notifications: expect.arrayContaining([expect.objectContaining({ id: current.id, read: true, status: 'pending' })]) });

        expect(await bell.dismissNotification(current.id)).toEqual({ success: true });
        expect(await db.companyInvitation.findUnique({ where: { id: pending.id }, select: { status: true } }))
            .toEqual({ status: 'PENDING' });
        expect(await bell.getUserNotifications('history')).toMatchObject({ unreadCount: 21, notifications: expect.arrayContaining([
            expect.objectContaining({ id: current.id, status: 'pending', dismissedAt: expect.any(String) }),
            expect.objectContaining({ id: old.id, status: 'expired' }),
            expect.objectContaining({ id: safe.id, status: 'verification' }),
            expect.objectContaining({ id: stopped.id, status: 'cancelled' }),
        ]) });
        expect(await bell.respondToNotificationInvitation(current.id, 'accept')).toEqual({ success: true, archiveHref: '/dashboard/archive?company=' + companyId });
        expect(await bell.getUserNotifications('history')).toMatchObject({ unreadCount: 21,
            notifications: expect.arrayContaining([expect.objectContaining({ id: current.id, status: 'accepted' })]) });
        first = await bell.getUserNotifications('inbox', 9);
        expect(first).toEqual({ unreadCount: 21, hasMore: false, notifications: [] });
    });

    it('normalizes the address, creates nothing before verification, and consumes the code once', async () => {
        const email = address('new');
        const started = await reg.beginRegistration(email.toUpperCase(), undefined, password);
        const id = started.challengeId!;
        expect(id).toBeTruthy();
        expect(await db.user.findUnique({ where: { email } })).toBeNull();
        const code = take(email);
        expect((await reg.beginRegistration(email, undefined, password)).error).toBeTruthy();
        expect((await reg.resendRegistrationCode(id)).error).toBeTruthy();
        expect((await reg.confirmRegistration(id, wrong(code), password)).error).toBeTruthy();
        const results = await Promise.all(Array.from({ length: 2 }, () => reg.confirmRegistration(id, code, password)));
        expect(results.filter(x => 'success' in x && x.success)).toHaveLength(1);
        expect(await db.user.count({ where: { email } })).toBe(1);
        expect(await db.registrationChallenge.findUnique({ where: { id } })).toBeNull();
        expect(mailbox).toHaveLength(1);
    });

    it('uses only one code for invited registration and never grants membership implicitly', async () => {
        const email = address('invited');
        const link = await invitation(email);
        const differentLink = await invitation(email);
        expect((await reg.beginRegistration(address('wrong'), link.token, password)).error).toBeTruthy();
        const start = await reg.beginRegistration(email, link.token, password);
        expect(await reg.confirmRegistration(start.challengeId!, take(email), password))
            .toMatchObject({ success: true, invite: link.token });
        const user = await db.user.findUniqueOrThrow({ where: { email } });
        expect(await db.userCompany.count({ where: { userId: user.id } })).toBe(0);

        mocks.auth.mockResolvedValue({ user: { id: user.id, email } });
        expect((await inv.getInvitationByToken(link.token)).invitation?.verifiedDuringRegistration).toBe(true);
        expect((await inv.getInvitationByToken(differentLink.token)).invitation?.verifiedDuringRegistration).toBe(false);
        expect((await inv.acceptInvitation(differentLink.token)).error).toBeTruthy();
        expect((await inv.sendInvitationEmailCode(link.token)).error).toBeTruthy();
        expect(await inv.acceptInvitation(link.token, '', true)).toEqual({ success: true, archiveHref: '/dashboard/archive?company=' + companyId });
        expect(await db.userCompany.findMany({ where: { userId: user.id }, select: { role: true, companyId: true } }))
            .toEqual([{ role: 'VIEWER', companyId }]);
        expect((await db.user.findUnique({ where: { email } }))?.activeCompanyId).toBe(companyId);
        expect((await inv.acceptInvitation(link.token, '', true)).error).toBeTruthy();
        expect(mailbox).toHaveLength(1);
    });

    it('continues registration from a standard invitation and proves the email once', async () => {
        vi.stubEnv('MRNODE_INVITE_EMAIL_VERIFICATION_ENABLED', '0');
        vi.stubEnv('MRNODE_REGISTRATION_EMAIL_VERIFICATION_ENABLED', '0');
        try {
            const email = address('ordinary-invite');
            const seed = await invitation(email);
            const link = await db.companyInvitation.update({ where: { id: seed.id }, data: { requiresEmailConfirmation: false } });
            expect((await inv.getInvitationByToken(link.token)).invitation).toMatchObject({ mode: 'guest', needsEmailCode: true });
            const reader = await import('@/lib/invitation-pilot-auth');
            expect(await reader.readCompanyAuthInvite(link.token)).toBe(link.token);
            expect(await reader.readPilotAuthInvite(link.token)).toBeUndefined();
            const start = await reg.beginRegistration(email, link.token, password);
            expect(start.challengeId).toBeTruthy();
            expect(await reg.confirmRegistration(start.challengeId!, take(email), password))
                .toMatchObject({ success: true, invite: link.token });
            const user = await db.user.findUniqueOrThrow({ where: { email } });
            expect(await db.userCompany.count({ where: { userId: user.id } })).toBe(0);
            mocks.auth.mockResolvedValue({ user: { id: user.id, email } });
            expect(await inv.acceptInvitation(link.token, undefined, true)).toEqual({ success: true, archiveHref: '/dashboard/archive?company=' + companyId });
            expect((await db.user.findUnique({ where: { email } }))?.activeCompanyId).toBe(companyId);
            expect(mailbox).toHaveLength(1);
        } finally {
            vi.stubEnv('MRNODE_INVITE_EMAIL_VERIFICATION_ENABLED', '1');
            vi.stubEnv('MRNODE_REGISTRATION_EMAIL_VERIFICATION_ENABLED', '1');
        }
    });

    it('lets only the owner cancel a pending link and closes unused invitations on revocation', async () => {
        const email = address('revocation');
        const target = await db.user.create({ data: { email, passwordHash: 'unused' } });
        await db.userCompany.upsert({ where: { userId_companyId: { userId: operator, companyId } },
            create: { userId: operator, companyId, role: 'OWNER', isActive: true }, update: {} });
        await db.userCompany.create({ data: { userId: target.id, companyId, role: 'VIEWER', isActive: true } });
        const first = await invitation(email, target.id);
        const second = await invitation(email);
        mocks.auth.mockResolvedValue({ user: { id: target.id, email } });
        expect((await inv.getInvitations(companyId)).error).toBeTruthy();
        expect((await inv.cancelInvitation(companyId, first.id)).error).toBeTruthy();

        mocks.auth.mockResolvedValue({ user: { id: operator, email: address('owner') } });
        expect(await inv.cancelInvitation(companyId, first.id)).toEqual({ success: true });
        expect((await inv.getInvitations(companyId)).invitations).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: first.id, status: 'CANCELLED' }),
            expect.objectContaining({ id: second.id, status: 'PENDING' }),
        ]));
        expect(await inv.removeCompanyMember(companyId, target.id)).toEqual({ success: true });
        expect((await db.companyInvitation.findUniqueOrThrow({ where: { id: second.id } })).status).toBe('CANCELLED');
        expect(await db.userCompany.findUnique({ where: { userId_companyId: { userId: target.id, companyId } } })).toBeNull();
        expect(mailbox).toHaveLength(0);
    });

    it('uses a new six-digit code for an existing signed-in user and rejects other accounts', async () => {
        const email = address('existing');
        const previous = await db.company.create({ data: { name: 'Already selected', edrpou: prefix + '0' } });
        const user = await db.user.create({ data: { email, passwordHash: 'unused', activeCompanyId: previous.id } });
        await db.userCompany.create({ data: { userId: user.id, companyId: previous.id, role: 'OWNER', isActive: true } });
        const link = await invitation(email, user.id);
        mocks.auth.mockResolvedValue({ user: { id: operator, email: address('owner') } });
        expect((await inv.sendInvitationEmailCode(link.token)).error).toBeTruthy();
        mocks.auth.mockResolvedValue({ user: { id: user.id, email } });
        expect(await inv.sendInvitationEmailCode(link.token)).toEqual({ success: true });
        expect((await inv.sendInvitationEmailCode(link.token)).error).toBeTruthy();
        const code = take(email);
        expect((await inv.acceptInvitation(link.token, wrong(code), true)).error).toBeTruthy();
        expect(await inv.acceptInvitation(link.token, code, true)).toEqual({ success: true, archiveHref: '/dashboard/archive?company=' + companyId });
        expect((await db.user.findUniqueOrThrow({ where: { id: user.id } })).activeCompanyId).toBe(previous.id);
        expect((await db.companyInvitation.findUnique({ where: { id: link.id } }))?.emailCodeHash).toBeNull();
        expect(mailbox).toHaveLength(1);
    });

    it('preserves attempt limits through resends and blocks expired codes in both flows', async () => {
        const email = address('limited');
        const start = await reg.beginRegistration(email, undefined, password);
        const id = start.challengeId!;
        const firstCode = take(email);
        await reg.confirmRegistration(id, wrong(firstCode), password);
        await db.registrationChallenge.update({ where: { id }, data: { lastSentAt: new Date(Date.now() - 61_000) } });
        expect(await reg.resendRegistrationCode(id)).toEqual({ success: true });
        expect((await db.registrationChallenge.findUnique({ where: { id } }))?.attempts).toBe(1);
        const code = take(email);
        expect(code).not.toBe(firstCode);
        expect((await reg.confirmRegistration(id, firstCode, password)).error).toBeTruthy();
        for (let i = 0; i < 3; i++) await reg.confirmRegistration(id, wrong(code), password);
        expect((await reg.confirmRegistration(id, code, password)).error).toMatch(/Забагато спроб/);
        expect((await reg.resendRegistrationCode(id)).error).toMatch(/Вичерпано/);
        await db.registrationChallenge.update({ where: { id }, data: { expiresAt: new Date(0) } });
        expect((await reg.confirmRegistration(id, code, password)).error).toMatch(/прострочився/);
        expect(await db.user.count({ where: { email } })).toBe(0);

        const viewerEmail = address('invite-limit');
        const user = await db.user.create({ data: { email: viewerEmail, passwordHash: 'unused' } });
        const link = await invitation(viewerEmail, user.id);
        mocks.auth.mockResolvedValue({ user: { id: user.id, email: viewerEmail } });
        expect(await inv.sendInvitationEmailCode(link.token)).toEqual({ success: true });
        const inviteCode = take(viewerEmail);
        for (let i = 0; i < 5; i++) await inv.acceptInvitation(link.token, wrong(inviteCode), true);
        expect((await inv.acceptInvitation(link.token, inviteCode)).error).toMatch(/Забагато/);
        expect((await inv.sendInvitationEmailCode(link.token)).error).toMatch(/Вичерпано/);
        expect(await db.userCompany.count({ where: { userId: user.id } })).toBe(0);
    });

    it('limits the pilot to the configured address and company and stops it at expiry', async () => {
        const email = address('pilot');
        vi.stubEnv('MRNODE_INVITE_EMAIL_VERIFICATION_ENABLED', '');
        vi.stubEnv('MRNODE_REGISTRATION_EMAIL_VERIFICATION_ENABLED', '');
        vi.stubEnv('MRNODE_INVITE_PILOT_ENABLED', '1');
        vi.stubEnv('MRNODE_INVITE_PILOT_COMPANY_ID', companyId);
        vi.stubEnv('MRNODE_INVITE_PILOT_EMAIL', email);
        vi.stubEnv('MRNODE_INVITE_PILOT_UNTIL', new Date(Date.now() + 600_000).toISOString());
        const ordinary = address('outside');
        expect(await reg.beginRegistration(ordinary, undefined, password)).toEqual({ registered: true });
        expect(await db.user.count({ where: { email: ordinary } })).toBe(1);
        expect(mailbox).toHaveLength(0);
        const otherCompany = await db.company.create({ data: { name: 'Outside scope', edrpou: randomBytes(4).toString('hex') } });
        const wrongCompany = await db.companyInvitation.create({ data: {
            email, companyId: otherCompany.id, invitedBy: operator, token: randomBytes(32).toString('hex'),
            role: 'VIEWER', requiresEmailConfirmation: true, expiresAt: new Date(Date.now() + 3_600_000),
        } });
        expect((await reg.beginRegistration(email, wrongCompany.token, password)).error).toBeTruthy();
        expect(mailbox).toHaveLength(0);

        const start = await reg.beginRegistration(email, undefined, password);
        expect(start.challengeId).toBeTruthy();
        const code = take(email);
        expect(await db.user.count({ where: { email } })).toBe(0);

        vi.stubEnv('MRNODE_INVITE_PILOT_UNTIL', new Date(Date.now() - 1000).toISOString());
        expect((await reg.confirmRegistration(start.challengeId!, code, password)).error).toBeTruthy();
        expect((await reg.resendRegistrationCode(start.challengeId!)).error).toBeTruthy();
        expect(await db.user.count({ where: { email } })).toBe(0);
        expect(mailbox).toHaveLength(1);
    });

});
