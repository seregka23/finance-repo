import { TestBed } from '@angular/core/testing';
import { AuthPanel } from './auth-panel';

describe('AuthPanel', () => {
  it('clears password fields and keeps the email when switching modes', async () => {
    const fixture = TestBed.createComponent(AuthPanel);
    const panel = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();

    panel.querySelector<HTMLButtonElement>('.auth-choices button')!.click();
    await fixture.whenStable();

    const email = panel.querySelector<HTMLInputElement>('#auth-email')!;
    const password = () => panel.querySelector<HTMLInputElement>('#auth-password')!;
    const confirmation = () => panel.querySelector<HTMLInputElement>('#auth-confirmation');
    const switchMode = () => panel.querySelector<HTMLButtonElement>('.auth-switch')!.click();
    const type = (input: HTMLInputElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };

    type(email, 'audit@example.test');
    type(password(), 'synthetic-sign-in-password');
    expect(password().autocomplete).toBe('current-password');

    switchMode();
    await fixture.whenStable();
    expect(email.value).toBe('audit@example.test');
    expect(password().autocomplete).toBe('new-password');
    expect(password().value).toBe('');
    expect(confirmation()?.value).toBe('');

    type(password(), 'synthetic-registration-password');
    type(confirmation()!, 'synthetic-registration-password');
    switchMode();
    await fixture.whenStable();
    expect(email.value).toBe('audit@example.test');
    expect(password().autocomplete).toBe('current-password');
    expect(password().value).toBe('');
    expect(confirmation()).toBeNull();

    switchMode();
    await fixture.whenStable();
    expect(confirmation()?.value).toBe('');
  });
});

import { signal } from '@angular/core';
import { vi } from 'vitest';
import { Api, ApiError } from '../../../core/api';

describe('email code authentication', () => {
  const request = vi.fn();
  const refreshSession = vi.fn();
  beforeEach(() => {
    request.mockReset().mockResolvedValue(undefined);
    refreshSession.mockReset().mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: Api,
          useValue: {
            request,
            refreshSession,
            sessionNotice: signal(''),
            handleError: async () => 'Error',
          },
        },
      ],
    });
  });
  async function setup(choice: number) {
    const fixture = TestBed.createComponent(AuthPanel);
    await fixture.whenStable();
    const panel = fixture.nativeElement as HTMLElement;
    panel.querySelectorAll<HTMLButtonElement>('.auth-choices button')[choice].click();
    await fixture.whenStable();
    const set = (selector: string, value: string) => {
      const input = panel.querySelector<HTMLInputElement>(selector)!;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const submit = async () => {
      panel
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await fixture.whenStable();
    };
    return { fixture, panel, set, submit };
  }
  it('requests and resends a code and registers with it', async () => {
    const { fixture, panel, set, submit } = await setup(1);
    set('#auth-email', 'person@example.test');
    panel.querySelector<HTMLButtonElement>('#auth-request-code')!.click();
    await fixture.whenStable();
    expect(request).toHaveBeenCalledWith('/auth/request-code', 'POST', {
      email: 'person@example.test',
    });
    expect(panel.querySelector('[role="status"]')).toBeTruthy();
    panel.querySelector<HTMLButtonElement>('#auth-request-code')!.click();
    await fixture.whenStable();
    expect(request).toHaveBeenCalledTimes(2);
    set('#auth-password', 'long-password-123');
    set('#auth-confirmation', 'long-password-123');
    set('#auth-code', 'a'.repeat(32));
    await submit();
    expect(request).toHaveBeenLastCalledWith('/auth/register', 'POST', {
      email: 'person@example.test',
      password: 'long-password-123',
      code: 'a'.repeat(32),
    });
    expect(refreshSession).toHaveBeenCalled();
  });
  it('recovers with a new password and code', async () => {
    const { fixture, panel, set, submit } = await setup(0);
    panel.querySelector<HTMLButtonElement>('#auth-forgot-password')!.click();
    await fixture.whenStable();
    set('#auth-email', 'person@example.test');
    set('#auth-password', 'long-password-123');
    set('#auth-confirmation', 'long-password-123');
    set('#auth-code', 'b'.repeat(32));
    await submit();
    expect(request).toHaveBeenCalledWith('/auth/recover', 'POST', {
      email: 'person@example.test',
      password: 'long-password-123',
      code: 'b'.repeat(32),
    });
  });
  it('asks legacy users for a code and clears the challenge when email changes', async () => {
    request.mockRejectedValueOnce(new ApiError('EMAIL_VERIFICATION_REQUIRED', '', 403));
    const { fixture, panel, set, submit } = await setup(0);
    set('#auth-email', 'person@example.test');
    set('#auth-password', 'existing-password');
    await submit();
    expect(request).toHaveBeenCalledWith('/auth/login', 'POST', {
      email: 'person@example.test',
      password: 'existing-password',
    });
    set('#auth-code', 'c'.repeat(32));
    request.mockRejectedValueOnce(new ApiError('INVALID_CREDENTIALS', '', 401));
    await submit();
    expect(request).toHaveBeenLastCalledWith('/auth/login', 'POST', {
      email: 'person@example.test',
      password: 'existing-password',
      code: 'c'.repeat(32),
    });
    set('#auth-email', 'other@example.test');
    await fixture.whenStable();
    expect(panel.querySelector('#auth-code')).toBeNull();
  });
});
