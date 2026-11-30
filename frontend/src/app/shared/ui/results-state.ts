import { Localization } from '../../core/i18n/localization';
import { Component, inject, input, output } from '@angular/core';
import { MatButton } from '@angular/material/button';

@Component({
  selector: 'app-results-state',
  imports: [MatButton],
  template: `@if (variant() === 'no-match') {
      <p class="empty">{{ i18n.t('No results match your filters.') }}</p>
      <button matButton="outlined" type="button" (click)="reset.emit()">
        {{ i18n.t('Reset filters') }}
      </button>
    } @else {
      <p class="empty">{{ message() }}</p>
    }`,
})
export class ResultsState {
  protected readonly i18n = inject(Localization);
  readonly variant = input<'empty' | 'no-match'>('empty');
  readonly message = input('No results yet.');
  readonly reset = output<void>();
}
