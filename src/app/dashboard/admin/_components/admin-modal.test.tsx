import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, expect, it } from 'vitest';
import { AdminModal } from './admin-modal';

beforeEach(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value: function (this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value: function (this: HTMLDialogElement) { this.open = false; } },
  });
});

function Fixture({ busy = false }: { busy?: boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    <button onClick={() => setOpen(true)}>Деталі</button>
    <AdminModal open={open} onDismiss={() => setOpen(false)} title="Помилки завдання" busy={busy}>
      <button onClick={() => setOpen(false)}>Закрити</button>
    </AdminModal>
  </>;
}

it('names the modal, focuses its heading, and restores the opener on Escape', () => {
  render(<Fixture />);
  const opener = screen.getByRole('button', { name: 'Деталі' });
  opener.focus();
  fireEvent.click(opener);
  const modal = screen.getByRole('dialog', { name: 'Помилки завдання' });
  expect(within(modal).getByRole('heading')).toHaveFocus();
  fireEvent(modal, new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(opener).toHaveFocus();
});

it('keeps a busy dialog open on Escape while an action is saving', () => {
  render(<Fixture busy />);
  fireEvent.click(screen.getByRole('button', { name: 'Деталі' }));
  fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
  expect(screen.getByRole('dialog')).toBeVisible();
});
