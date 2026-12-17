// @vitest-environment node
import React from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { archiveCompanyHref, readArchiveCompanyLink } from '@/lib/archive-company-link';
import ArchivePage from './page';

const fixtures = vi.hoisted(() => ({
    rollout: vi.fn(), context: vi.fn(), allow: vi.fn(), rows: vi.fn(), notice: vi.fn(), legacy: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/archive-form-pilot-access', () => ({getArchiveFormContext: fixtures.context}));
vi.mock('@/lib/archive-form-pilot', () => ({isArchiveFormRolloutEnabled: fixtures.rollout}));
vi.mock('@/auth', () => ({auth: async () => ({user: {id:'a-user', email:'fixture@example.test'}})}));
vi.mock('@/lib/company-access', () => ({filterAllowedCompanyIds: fixtures.allow}));
vi.mock('@/actions/notifications', () => ({getNoticeArchiveCompany: fixtures.notice}));
vi.mock('@/actions/declarations', () => ({getDeclarations:fixtures.legacy, getDeclarationsPaginated: fixtures.rows}));
vi.mock('./page-client', () => ({default: () => null}));

async function content(query: {company?: string | string[]; notice?: string}) {
    const page = await ArchivePage({searchParams: Promise.resolve(query)});
    const child = React.Children.only(page.props.children);
    return await child.type(child.props);
}

beforeEach(() => {
    vi.resetAllMocks();
    fixtures.rollout.mockReturnValue(true);
    fixtures.context.mockResolvedValue({companyId: "header-only"});
    fixtures.allow.mockImplementation(async (ids: string[]) => ids);
    fixtures.rows.mockResolvedValue({declarations:[], total: 0,totalPages:0});
});

it('links and seeds the same exact companies rather than the header company', async () => {
    expect(archiveCompanyHref(['scope-b','scope-c','scope-b'])).toBe('/dashboard/archive?company=scope-b&company=scope-c');
    expect(readArchiveCompanyLink(['scope-b','scope-c'])).toEqual(['scope-b','scope-c']);
    const page = await content({company:['scope-b','scope-c']});
    expect(fixtures.rows).toHaveBeenCalledExactlyOnceWith(1,20,{},null,'desc','list61',['scope-b','scope-c'],true);
    expect(page.props.initialCompanyIds).toEqual(['scope-b','scope-c']);
    expect(page.props.activeCompanyId).toBeUndefined();
    expect(page.props.independentCompanyScope).toBe(true);
    expect(fixtures.context).not.toHaveBeenCalled();
});

it('does not fetch another company for a malformed, revoked, or ambiguous link', async () => {
    fixtures.allow.mockResolvedValue(['scope-b']);
    await content({company:['scope-b','revoked']});
    await content({company:''});
    await content({notice:'old'});
    fixtures.notice.mockResolvedValue('scope-b');
    await content({company:'scope-b',notice:'ambiguous'});
    expect(fixtures.rows).not.toHaveBeenCalled();
    expect(fixtures.legacy).not.toHaveBeenCalled();
});

it('keeps allowed notification links and does not seed an ordinary visit from the header', async () => {
    fixtures.notice.mockResolvedValue('notice-company');
    const page = await content({notice:'fixture-notice'});
    expect(page.props.initialCompanyIds).toEqual(['notice-company']);
    expect(fixtures.rows).toHaveBeenLastCalledWith(1,20,{},null,'desc','list61',['notice-company'],true);
    const ordinary = await content({});
    expect(ordinary.props.initialCompanyIds).toBeUndefined();
    expect(ordinary.props.independentCompanyScope).toBe(true);
    expect(ordinary.props.declarations).toEqual([]);
    expect(fixtures.rows).toHaveBeenCalledTimes(1);
});


it('opens a permitted company link without a header selection, but still denies revoked access', async () => {
    fixtures.context.mockResolvedValue(null);
    const page = await content({company: 'just-joined'});
    expect(page.props.initialCompanyIds).toEqual(['just-joined']);
    expect(fixtures.rows).toHaveBeenCalledExactlyOnceWith(1,20,{},null,'desc','list61',['just-joined'],true);
    fixtures.allow.mockResolvedValueOnce([]);
    await content({company: 'just-joined'});
    expect(fixtures.rows).toHaveBeenCalledTimes(1);
    expect(fixtures.legacy).not.toHaveBeenCalled();
});

it.each([
    {company: 'scope-b'}, {company: ['scope-b', 'scope-c']},
    {notice: 'fixture-notice'}, {company: ''},
])('never opens a header company for an explicit link in reserve mode: %j', async query => {
    fixtures.rollout.mockReturnValue(false);
    const page = await content(query);
    const message = page.type();
    expect(message.props.children[1].props.role).toBe('alert');
    expect(message.props.children[1].props.children).toMatch(/резервному режимі/);
    expect(message.props.children[2].props.href).toBe('/dashboard/archive');
    expect(fixtures.context).not.toHaveBeenCalled();
    expect(fixtures.notice).not.toHaveBeenCalled();
    expect(fixtures.rows).not.toHaveBeenCalled();
    expect(fixtures.legacy).not.toHaveBeenCalled();
});

it('keeps both ordinary reserve paths without repurposing scoped links', async () => {
    fixtures.rollout.mockReturnValue(false);
    const pilot = await content({});
    expect(pilot.props.activeCompanyId).toBe('header-only');
    expect(pilot.props.archiveFormPilot).toBe(true);
    expect(fixtures.rows).toHaveBeenCalledExactlyOnceWith(1,20,{},null,'desc','list61',['header-only'],false);
    fixtures.context.mockResolvedValue(null);
    fixtures.legacy.mockResolvedValue([]);
    const classic = await content({});
    expect(classic.props.independentCompanyScope).toBeUndefined();
    expect(fixtures.legacy).toHaveBeenCalledOnce();
});
