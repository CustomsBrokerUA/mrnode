// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
const fakes = vi.hoisted(() => ({ auth: vi.fn(), lookup: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/auth', () => ({ auth: fakes.auth }));
vi.mock('@/lib/db', () => ({ db: { declaration: { findFirst: fakes.lookup } } }));
import { getDeclarationPdfSource } from './archive-source';

describe('PDF archive source', () => {
  afterEach(() => vi.resetAllMocks());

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

  it('returns no data unless the SQL query finds an active authorized membership', async () => {
    fakes.auth.mockResolvedValue({ user: { id: 'viewer-id' } });
    fakes.lookup.mockResolvedValue(null);
    expect(await getDeclarationPdfSource('declaration-123')).toBeNull();
    expect(fakes.lookup).toHaveBeenCalledWith({
      where: {
        id: 'declaration-123',
        company: { isActive: true, deletedAt: null, userCompanies: {
          some: { userId: 'viewer-id', isActive: true, role: { in: ['OWNER', 'MEMBER', 'VIEWER'] } },
        } },
      },
      select: { mrn: true, xmlData: true },
    });
  });
});
