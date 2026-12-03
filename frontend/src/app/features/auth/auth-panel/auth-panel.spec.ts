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
