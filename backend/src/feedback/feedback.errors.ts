import { apiError } from '../auth/auth.errors.js';

export const feedbackUnavailable = () =>
  apiError(
    503,
    'FEEDBACK_UNAVAILABLE',
    'Feedback is not configured or temporarily unavailable',
  );
