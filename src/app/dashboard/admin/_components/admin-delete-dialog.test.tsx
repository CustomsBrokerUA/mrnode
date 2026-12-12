import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminDeleteDialog } from './admin-delete-dialog';

const calls = vi.hoisted(() => ({ previewAdminDeletion:vi.fn(), executeAdminDeletion:vi.fn() }));
vi.mock('@/actions/admin-moderation',()=>calls);

beforeEach(()=>{
    vi.resetAllMocks();
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
});
const impact = {label:'Synthetic owner',confirmation:'owner@moderation.test',blocked:null,companies:[],
    counts:{declarations:0,deletedDeclarations:0,invitations:0,memberships:0}};
describe('moderation confirmation',()=>{
    it('requires awareness, exact target and credentials; reports stale preview without claiming success',async()=>{
        calls.previewAdminDeletion.mockResolvedValue({impact,proof:'fixture',expires:200});
        calls.executeAdminDeletion.mockResolvedValue({error:'Дані змінилися.'});
        const refresh=vi.fn();
        render(<AdminDeleteDialog id="synthetic-owner" kind="user" onDeleted={refresh} />);
        fireEvent.click(screen.getByRole('button',{name:'Видалити акаунт'}));
        expect(await screen.findByText(/це не забороняє повторну реєстрацію/i)).toBeVisible();
        const action=screen.getByRole('button',{name:'Видалити остаточно'});
        expect(action).toBeDisabled();
        fireEvent.change(screen.getByLabelText(/пошту акаунта/),{target:{value:impact.confirmation}});
        fireEvent.change(screen.getByLabelText('Твій пароль MRNode'),{target:{value:'test-password'}});
        fireEvent.click(action);
        expect(await screen.findByRole('alert')).toHaveTextContent('Дані змінилися.');
        expect(refresh).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Твій пароль MRNode')).toHaveValue('');
        expect(calls.executeAdminDeletion).toHaveBeenCalledExactlyOnceWith({kind:'user',id:'synthetic-owner'},
            {proof:'fixture',expires:200,confirmation:impact.confirmation,password:'test-password'});
    });

    it('shows a last-owner warning instead of a destructive button',async()=>{
        calls.previewAdminDeletion.mockResolvedValue({impact:{...impact,blocked:'Акаунт є останнім власником компанії.',
            companies:[{name:'Synthetic retained',role:'OWNER',lastOwner:true}]}});
        render(<AdminDeleteDialog id="synthetic-owner" kind="user" onDeleted={vi.fn()} />);
        fireEvent.click(screen.getByRole('button',{name:'Видалити акаунт'}));
        expect(await screen.findByRole('alert')).toHaveTextContent('останнім власником');
        expect(screen.queryByRole('button',{name:'Видалити остаточно'})).not.toBeInTheDocument();
    });

    it('counts the archive scope and refreshes after confirmed company purge',async()=>{
        const companyImpact={...impact,label:'Synthetic archived',confirmation:'91651030',
            counts:{declarations:2,deletedDeclarations:1,invitations:3,memberships:4}};
        calls.previewAdminDeletion.mockResolvedValue({impact:companyImpact,proof:'fixture',expires:200});
        calls.executeAdminDeletion.mockResolvedValue({success:true});
        const refresh=vi.fn();
        render(<AdminDeleteDialog id="synthetic-company" kind="company" onDeleted={refresh} />);
        fireEvent.click(screen.getByRole('button',{name:'Видалити назавжди'}));
        expect(await screen.findByText(/Декларацій: 2/)).toBeVisible();
        fireEvent.change(screen.getByLabelText(/код компанії для підтвердження/),{target:{value:companyImpact.confirmation}});
        fireEvent.change(screen.getByLabelText('Твій пароль MRNode'),{target:{value:'test-password'}});
        fireEvent.click(screen.getByRole('button',{name:'Видалити остаточно'}));
        await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
});
