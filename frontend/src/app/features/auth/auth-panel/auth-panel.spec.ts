import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { Api, ApiError } from '../../../core/api';
import { AuthPanel } from './auth-panel';

describe('email link authentication', () => {
  const request = vi.fn();
  const refreshSession = vi.fn();
  const session = signal<unknown>(null);
  const selectedId = signal<string | null>(null);
  beforeEach(() => {
    request.mockReset().mockResolvedValue(undefined);
    refreshSession.mockReset().mockResolvedValue(undefined);
    session.set(null);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: Api,
          useValue: {
            request,
            refreshSession,
            session,
            selectedId,
            sessionNotice: signal(''),
            handleError: async () => 'Error',
          },
        },
      ],
    });
  });
  async function setup(link?: { purpose: 'register' | 'verify' | 'recover'; token: string }) {
    const fixture = TestBed.createComponent(AuthPanel);
    if (link) fixture.componentRef.setInput('authLink', link);
    await fixture.whenStable();
    const panel = fixture.nativeElement as HTMLElement;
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
  it('registers and allows resending without signing in', async () => {
    const { fixture, panel, set, submit } = await setup();
    panel.querySelectorAll<HTMLButtonElement>('.auth-choices button')[1].click();
    await fixture.whenStable();
    for (let i = 0; i < 2; i++) {
      set('#auth-email', 'person@example.test');
      set('#auth-password', 'long-password-123');
      set('#auth-confirmation', 'long-password-123');
      await submit();
    }
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenCalledWith('/auth/register', 'POST', {
      email: 'person@example.test',
      password: 'long-password-123',
    });
    expect(panel.querySelector('[role="status"]')?.textContent).toContain('15 minutes');
    expect(refreshSession).not.toHaveBeenCalled();
  });
  it('shows email instructions for a legacy sign-in response', async () => {
    request.mockResolvedValueOnce({ pending: true });
    const { fixture, panel, set, submit } = await setup();
    panel.querySelector<HTMLButtonElement>('.auth-choices button')!.click();
    await fixture.whenStable();
    set('#auth-email', 'person@example.test');
    set('#auth-password', 'original-password');
    await submit();
    expect(request).toHaveBeenCalledWith('/auth/login', 'POST', {
      email: 'person@example.test',
      password: 'original-password',
    });
    expect(panel.querySelector('[role="status"]')?.textContent).toContain('15 minutes');
    expect(panel.querySelector<HTMLInputElement>('#auth-email')?.value).toBe('person@example.test');
    expect(panel.querySelector<HTMLInputElement>('#auth-password')?.value).toBe('');
    expect(refreshSession).not.toHaveBeenCalled();
  });
  it('requests a recovery link using only email', async () => {
    const { fixture, panel, set, submit } = await setup();
    panel.querySelector<HTMLButtonElement>('.auth-choices button')!.click();
    await fixture.whenStable();
    panel.querySelector<HTMLButtonElement>('#auth-forgot-password')!.click();
    await fixture.whenStable();
    set('#auth-email', 'person@example.test');
    await submit();
    expect(request).toHaveBeenCalledWith('/auth/request-recovery', 'POST', {
      email: 'person@example.test',
    });
  });
  it('confirms only on submission and retries with the original password', async () => {
    const token = 'a'.repeat(64);
    request.mockRejectedValueOnce(new ApiError('PASSWORD_REQUIRED', '', 403));
    const { set, submit } = await setup({ purpose: 'verify', token });
    expect(request).not.toHaveBeenCalled();
    await submit();
    expect(request).toHaveBeenCalledWith('/auth/confirm', 'POST', { purpose: 'verify', token });
    set('#auth-password', 'original-password');
    await submit();
    expect(request).toHaveBeenLastCalledWith('/auth/confirm', 'POST', {
      purpose: 'verify',
      token,
      password: 'original-password',
    });
    expect(refreshSession).toHaveBeenCalled();
  });
  it('resets a password and clears an existing session', async () => {
    session.set({ user: {} });
    selectedId.set('home');
    const token = 'b'.repeat(64);
    const { set, submit } = await setup({ purpose: 'recover', token });
    set('#auth-password', 'long-password-123');
    set('#auth-confirmation', 'long-password-123');
    await submit();
    expect(request).toHaveBeenCalledWith('/auth/recover', 'POST', {
      token,
      password: 'long-password-123',
    });
    expect(session()).toBeNull();
    expect(selectedId()).toBeNull();
  });
  it('offers guidance for an invalid link', async () => {
    request.mockRejectedValueOnce(new ApiError('INVALID_LINK', '', 401));
    const { panel, submit } = await setup({ purpose: 'register', token: 'c'.repeat(64) });
    await submit();
    expect(panel.querySelector('[role="alert"]')?.textContent).toContain('start again');
  });
});
