import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import LoginForm from '../login-form';

vi.mock('@/actions/login', () => ({ login: vi.fn() }));
vi.mock('@/actions/invitation-login', () => ({ loginForInvitation: vi.fn() }));

describe('password recovery on the login page', () => {
    it('shows the link beneath the password before a sign-in attempt', () => {
        const html = renderToStaticMarkup(<LoginForm recoveryEnabled />);
        const password = html.indexOf('id="password"');
        const recovery = html.indexOf('href="/forgot-password"');
        expect(password).toBeGreaterThan(-1);
        expect(recovery).toBeGreaterThan(password);
        expect(html).toContain('Забули пароль?');
    });
    it('does not display the public link when recovery is disabled', () => {
        expect(renderToStaticMarkup(<LoginForm />)).not.toContain('/forgot-password');
    });
});
