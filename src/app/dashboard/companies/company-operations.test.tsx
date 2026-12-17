import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CompanyOperations } from './company-operations';

const { getLogs } = vi.hoisted(() => ({ getLogs: vi.fn() }));
vi.mock('@/actions/companies', () => ({ getCompanyOperationLogs: getLogs }));

const owner = { id: 'owner', name: 'Власна компанія', edrpou: '00000001', role: 'OWNER' as const, isActiveCompany: true };
const member = { id: 'member', name: 'Компанія учасника', edrpou: '00000002', role: 'MEMBER' as const };
const viewer = { id: 'viewer', name: 'Лише перегляд', edrpou: '00000003', role: 'VIEWER' as const };
const deleted = { ...owner, id: 'deleted', name: 'Видалена компанія', deletedAt: new Date() };

function Journal({ companies }: { companies: Array<typeof owner | typeof member | typeof viewer | typeof deleted> }) {
  const [id, setId] = useState('');
  return <CompanyOperations companies={companies} companyId={id} onCompanyChange={setId} />;
}

function result(text: string) {
  return { success: true, logs: [{ id: text, operation: text, status: 'success', createdAt: new Date() }] };
}
function choose(id: string) {
  fireEvent.change(screen.getByRole('combobox', { name: 'Компанія журналу' }), { target: { value: id } });
}

beforeEach(() => getLogs.mockReset());

describe('Журнал операцій компанії', () => {
  it('відкриває єдину дозволену компанію без списку, навіть якщо активна інша', async () => {
    getLogs.mockResolvedValue(result('Операція учасника'));
    render(<Journal companies={[{ ...viewer, isActiveCompany: true } as typeof viewer, member, deleted]} />);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(await screen.findByText('Операція учасника')).toBeVisible();
    expect(getLogs).toHaveBeenCalledExactlyOnceWith(member.id, 100);
  });

  it('за кількох компаній чекає вибору і не пропонує переглядача чи видалену компанію', async () => {
    getLogs.mockResolvedValue({ success: true, logs: [] });
    render(<Journal companies={[owner, member, viewer, deleted]} />);
    expect(getLogs).not.toHaveBeenCalled();
    const picker = screen.getByRole('combobox', { name: 'Компанія журналу' });
    expect(within(picker).getAllByRole('option').map(option => option.textContent)).toEqual([
      'Виберіть компанію', 'Власна компанія · 00000001', 'Компанія учасника · 00000002',
    ]);
    choose(member.id);
    expect(await screen.findByText('Операцій поки немає.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Оновити' }));
    expect(await screen.findByText('Операцій поки немає.')).toBeVisible();
    expect(getLogs.mock.calls).toEqual([[member.id, 100], [member.id, 100]]);
  });

  it('не показує запізнілу відповідь попередньої компанії', async () => {
    let finishOld!: (value: ReturnType<typeof result>) => void;
    getLogs.mockImplementation((id: string) => id === owner.id
      ? new Promise(resolve => { finishOld = resolve; })
      : Promise.resolve(result('Поточна операція')));
    render(<Journal companies={[owner, member]} />);
    choose(owner.id);
    choose(member.id);
    expect(await screen.findByText('Поточна операція')).toBeVisible();
    await act(async () => finishOld(result('Запізніла операція')));
    expect(screen.queryByText('Запізніла операція')).not.toBeInTheDocument();
  });

  it('при втраті доступу до явного вибору прибирає записи й не підставляє навіть єдину іншу компанію', async () => {
    getLogs.mockResolvedValue(result('Недоступна операція'));
    const { rerender } = render(<Journal companies={[owner, member]} />);
    choose(owner.id);
    expect(await screen.findByText('Недоступна операція')).toBeVisible();
    rerender(<Journal companies={[member]} />);
    expect(screen.queryByText('Недоступна операція')).not.toBeInTheDocument();
    expect(screen.getByText('Вибрана компанія більше недоступна для журналу.')).toBeVisible();
    expect(getLogs).toHaveBeenCalledExactlyOnceWith(owner.id, 100);
  });

  it('не плутає відмову сервера з порожнім журналом', async () => {
    getLogs.mockResolvedValueOnce(result('Попередня операція')).mockResolvedValueOnce({ error: 'Доступ заборонено' });
    render(<Journal companies={[member]} />);
    expect(await screen.findByText('Попередня операція')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Оновити' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося завантажити операції');
    expect(screen.queryByText('Попередня операція')).not.toBeInTheDocument();
    expect(screen.queryByText('Операцій поки немає.')).not.toBeInTheDocument();
  });

  it('не завантажує журнал без придатного доступу', () => {
    render(<Journal companies={[viewer, deleted]} />);
    expect(screen.getByText(/Журнал доступний лише/)).toBeVisible();
    expect(getLogs).not.toHaveBeenCalled();
  });
});
