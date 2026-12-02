import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { App } from './app';
import { Api, ApiError } from './core/api';

@Component({ template: '<h1>Protected test page</h1>' })
class ProtectedTestPage {}

beforeEach(() => localStorage.setItem('family-finance-language', 'en'));
afterEach(() => localStorage.removeItem('family-finance-language'));

describe('household session', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });
  it('shows an unavailable state when sign-in is unconfigured', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ configured: false, signInUrl: null, signOutUrl: null }), {
        status: 200,
      }),
    );
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([])],
    }).compileComponents();
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('Sign-in is temporarily unavailable');
    });
    expect(fixture.nativeElement.textContent).toContain('Sign-in is temporarily unavailable');
    expect(fixture.nativeElement.querySelector('a[href*="login"]')).toBeNull();
  });
  it('registers with matching passwords and refreshes the session', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).endsWith('/auth/config'))
        return new Response(
          JSON.stringify({ configured: true, signInUrl: null, signOutUrl: null }),
        );
      if (String(url).endsWith('/auth/register'))
        return new Response(JSON.stringify({ user: { email: 'a@example.com' } }), { status: 201 });
      if (
        String(url).endsWith('/session') &&
        fetchMock.mock.calls.some(([path]) => String(path).endsWith('/auth/register'))
      ) {
        return new Response(JSON.stringify({ user: { email: 'a@example.com' }, households: [] }));
      }
      return new Response('{}', { status: 401 });
    });
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([])],
    }).compileComponents();
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('Create account');
    });
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('[role="alert"]')).toBeNull();
    const button = Array.from(element.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Create account',
    )!;
    button.click();
    fixture.detectChanges();
    const set = (selector: string, value: string) => {
      element.querySelector<HTMLInputElement>(selector)!.value = value;
    };
    set('#auth-email', 'a@example.com');
    set('#auth-password', 'longpassword123');
    set('#auth-confirmation', 'differentpassword');
    element
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(element.textContent).toContain('Passwords do not match');
    set('#auth-confirmation', 'longpassword123');
    element
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await fixture.whenStable();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/auth/register',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ email: 'a@example.com', password: 'longpassword123' }),
      }),
    );
    expect(TestBed.inject(Api).session()?.user.email).toBe('a@example.com');
  });
  it('explains a session expiry once and restores the same route after signing in again', async () => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    const expiredMessage = 'Your session has ended. Please sign in again.';
    const unsigned = () => json({ error: { code: 'UNAUTHENTICATED' } }, 401);
    let signedIn = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      const path = String(url);
      if (path.endsWith('/auth/config')) return json({ configured: true });
      if (path.endsWith('/session')) {
        return signedIn
          ? json({ user: { email: 'a@example.com' }, households: [{ id: 'household' }] })
          : unsigned();
      }
      if (path.endsWith('/auth/login')) {
        if (JSON.parse(String(options?.body)).password !== 'valid-password') {
          return json({ error: { code: 'INVALID_CREDENTIALS' } }, 401);
        }
        signedIn = true;
        return json({ user: { email: 'a@example.com' } });
      }
      if (path.endsWith('/auth/logout')) {
        signedIn = false;
        return new Response(null, { status: 204 });
      }
      return unsigned();
    });
    TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([{ path: 'accounts', component: ProtectedTestPage }])],
    });
    const fixture = TestBed.createComponent(App);
    const element = fixture.nativeElement as HTMLElement;
    const router = TestBed.inject(Router);
    const api = TestBed.inject(Api);
    await router.navigateByUrl('/accounts?create=1');
    await fixture.whenStable();
    expect(element.textContent).toContain('Protected test page');
    expect(element.textContent).not.toContain(expiredMessage);

    signedIn = false;
    const handleProtectedRequest = (path: string) =>
      api.request(path).catch((error: unknown) => api.handleError(error));
    await Promise.all([
      handleProtectedRequest('/households/household/accounts'),
      handleProtectedRequest('/households/household/members'),
    ]);
    await fixture.whenStable();
    const alerts = () =>
      Array.from(element.querySelectorAll('[role="alert"]'), (alert) => alert.textContent?.trim());
    expect(router.url).toBe('/accounts?create=1');
    expect(element.textContent).not.toContain('Protected test page');
    expect(alerts()).toEqual([expiredMessage]);

    const button = (text: string) =>
      Array.from(element.querySelectorAll('button')).find(
        (item) => item.textContent?.trim() === text,
      )!;
    button('Sign in').click();
    await fixture.whenStable();
    const submit = async (password: string) => {
      element.querySelector<HTMLInputElement>('#auth-email')!.value = 'a@example.com';
      element.querySelector<HTMLInputElement>('#auth-password')!.value = password;
      element
        .querySelector('app-auth-panel form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await fixture.whenStable();
    };
    await submit('wrong-password');
    expect(alerts()).toEqual([expiredMessage, 'Invalid email or password.']);

    await submit('valid-password');
    expect(router.url).toBe('/accounts?create=1');
    expect(element.textContent).toContain('Protected test page');
    expect(alerts()).toEqual([]);

    button('Sign out').click();
    await fixture.whenStable();
    expect(element.querySelector('app-auth-panel')).not.toBeNull();
    expect(alerts()).toEqual([]);
  });
  it('preserves a selected household only while it remains in the session', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          user: { email: 'a@example.com' },
          households: [{ id: 'one' }, { id: 'two' }],
        }),
      ),
    );
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ user: { email: 'a@example.com' }, households: [{ id: 'one' }] }),
      ),
    );
    const api = TestBed.inject(Api);
    await api.refreshSession('two');
    expect(api.selectedId()).toBe('two');
    await api.refreshSession();
    expect(api.selectedId()).toBe('one');
  });
  it('carries the expiry notice when a missing household refresh returns 401', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ user: { email: 'a@example.com' }, households: [{ id: 'old' }] }),
      ),
    );
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: 'UNAUTHENTICATED' } }), { status: 401 }),
    );
    const api = TestBed.inject(Api);
    await api.refreshSession();
    const message = await api.handleError(new ApiError('HOUSEHOLD_NOT_FOUND', 'Missing', 404));

    expect(api.sessionNotice()).toBe('Your session has ended. Please sign in again.');
    expect(message).toBe(api.sessionNotice());
    expect(api.session()).toBeNull();
    expect(api.selectedId()).toBeNull();
  });
  it('turns structured API failures into actionable errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({ error: { code: 'HOUSEHOLD_FULL', message: 'Household is full' } }),
        { status: 409 },
      ),
    );
    const api = TestBed.inject(Api);
    await expect(
      api.request('/households/x/invitations', 'POST', { email: 'b@example.com' }),
    ).rejects.toMatchObject({ code: 'HOUSEHOLD_FULL', status: 409 });
    api.selectedId.set('stale');
    expect(await api.handleError(new ApiError('UNAUTHENTICATED', 'No session', 401))).toContain(
      'sign in',
    );
    expect(api.selectedId()).toBeNull();
  });
});

describe('invitation form', () => {
  afterEach(() => vi.restoreAllMocks());
  it('submits the owner invitation through Angular without navigating away', async () => {
    const { Settings } = await import('./features/settings/settings');
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const household = {
      id: 'household',
      name: 'Our household',
      baseCurrency: 'RSD',
      timeZone: 'Europe/Belgrade',
      role: 'owner' as const,
      memberId: 'owner',
    };
    const api = TestBed.inject(Api);
    api.session.set({ user: { email: 'owner@example.com' }, households: [household] });
    api.selectedId.set(household.id);
    const request = vi
      .spyOn(api, 'request')
      .mockImplementation(async (path: string, method?: string) => {
        if (method === 'POST') return { token: 'invitation-token' };
        return {
          members: [{ id: 'owner', email: 'owner@example.com', role: 'owner', status: 'active' }],
          invitations: [],
        };
      });
    const fixture = TestBed.createComponent(Settings);
    fixture.detectChanges();
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const input = element.querySelector<HTMLInputElement>('input[type="email"]')!;
    input.value = 'member@example.com';
    input.dispatchEvent(new Event('input'));
    const form = input.closest('form')!;
    const submit = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(submit);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(submit.defaultPrevented).toBe(true);
    expect(request).toHaveBeenCalledWith('/households/household/invitations', 'POST', {
      email: 'member@example.com',
    });
    expect(element.querySelector<HTMLInputElement>('#invite-link')?.value).toContain(
      '/#invite=invitation-token',
    );
  });
});

describe('invitation links in an open app', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    history.replaceState({}, '', '/');
  });
  it('captures a new fragment invitation and removes it from the address bar', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ configured: false, signInUrl: null, signOutUrl: null })),
    );
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([])],
    }).compileComponents();
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const token = 'a'.repeat(43);
    history.replaceState({}, '', `/#invite=${token}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    fixture.detectChanges();
    expect(sessionStorage.getItem('family-invite')).toBe(token);
    expect(location.hash).toBe('');
  });
});
