// @vitest-environment jsdom
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get:vi.fn(), create:vi.fn(), update:vi.fn(), remove:vi.fn() }));
vi.mock('@/actions/comments',()=>({
    getCommentsByDeclarationId:mocks.get,createComment:mocks.create,updateComment:mocks.update,deleteComment:mocks.remove,
}));
import DeclarationComments from '../declaration-comments';
const row=(text:string)=>({id:'comment-fixture',text,createdAt:new Date(),updatedAt:new Date()});

beforeEach(()=>vi.resetAllMocks());

describe('role-scoped declaration comments',()=>{
    it('shows the comment but no edit/delete/create controls to a reader',async()=>{
        mocks.get.mockResolvedValue({success:true,canWrite:false,data:[row('Visible fixture')]});
        render(<DeclarationComments declarationId="synthetic-one"/>);
        expect(await screen.findByText('Visible fixture')).toBeTruthy();
        expect(screen.queryByRole('button',{name:'Додати коментар'})).toBeNull();
        expect(screen.queryByRole('button',{name:'Редагувати коментар'})).toBeNull();
        expect(screen.queryByRole('button',{name:'Видалити коментар'})).toBeNull();
    });
    it('exposes editing only after server-authorized response and ignores an old selection',async()=>{
        let release: (value:unknown)=>void=()=>{};
        mocks.get.mockImplementation((id:string)=>id==='synthetic-one'
            ? new Promise(resolve=>{ release=resolve; })
            : Promise.resolve({success:true,canWrite:false,data:[row('New scope fixture')]}));
        const view=render(<DeclarationComments declarationId="synthetic-one"/>);
        expect(screen.queryByRole('button',{name:'Додати коментар'})).toBeNull();
        view.rerender(<DeclarationComments declarationId="synthetic-two"/>);
        expect(await screen.findByText('New scope fixture')).toBeTruthy();
        await act(async()=>{ release({success:true,canWrite:true,data:[row('Previous scope fixture')]}); });
        expect(screen.queryByText('Previous scope fixture')).toBeNull();
        expect(screen.queryByRole('button',{name:'Додати коментар'})).toBeNull();
        mocks.get.mockResolvedValue({success:true,canWrite:true,data:[row('Writable fixture')]});
        view.rerender(<DeclarationComments declarationId="synthetic-three"/>);
        expect(await screen.findByRole('button',{name:'Редагувати коментар'})).toBeTruthy();
        expect(screen.getByRole('button',{name:'Додати коментар'})).toBeTruthy();
    });
});
