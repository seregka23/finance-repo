export const FEEDBACK_TOKEN = Symbol('FEEDBACK_TOKEN');
export const GITHUB_FEEDBACK_ISSUES =
  'https://api.github.com/repos/seregka23/finance-repo/issues';

export function githubFeedbackHeaders(token: string) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'family-finance-feedback',
  };
}
