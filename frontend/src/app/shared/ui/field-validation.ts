import { computed, Directive, input } from '@angular/core';

export interface FieldIssue {
  field: string;
  message: string;
}

@Directive({
  selector: '[validationField]',
  host: {
    '[attr.id]': 'validationField()',
    '[attr.aria-invalid]': 'invalid() ? "true" : null',
    '[attr.aria-describedby]': 'invalid() ? validationField() + "-error" : null',
  },
})
export class FieldValidation {
  readonly validationField = input.required<string>();
  readonly validationIssue = input<FieldIssue | null>(null);
  protected readonly invalid = computed(
    () => this.validationField() === this.validationIssue()?.field,
  );
}
