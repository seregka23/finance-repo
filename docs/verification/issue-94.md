# Issue #94 — Sign-in and registration form re-audit

The four previously reported form defects passed re-verification. Testing
covered `/` and the signed-out view of `/accounts?create=1` on commit
`4c8970c69d78352796ad25eb82f38a0f18314c5a`, using Chromium 156.0.8078.79,
the Angular production build, and the local Worker with disposable D1.
[Audit #94](https://github.com/seregka23/finance-repo/issues/94)

The 12 cases combined English, Russian, and Serbian Latin with a 1440 × 1000
desktop viewport and 320 × 812, 390 × 844, and 430 × 932 emulated mobile
viewports. No case had horizontal document overflow or a browser page error.
The 36 axe scans across the three rejected-submission states reported zero
violations. The Impeccable detector reported no findings in the auth template
or stylesheet.

## Results

| Scenario                                                                                 | Observed behavior                                                                                                                                                                                                                                                                                     | Original finding                                                 |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Enter either mode and press Tab                                                          | Entry focuses Email address. Tab reaches Password, Confirm password in registration, Submit, then the mode switch. The two action buttons have a 2 px focus outline at 5.44:1 against the panel.                                                                                                      | [#128, P3](https://github.com/seregka23/finance-repo/issues/128) |
| Submit a blank or malformed email, or a registration password shorter than 12 characters | Native validation focuses Email address or Password as applicable. No authentication request is sent.                                                                                                                                                                                                 |                                                                  |
| Submit different registration passwords of at least 12 characters                        | “Passwords do not match. Please check and try again.” appears below Confirm password. The field receives focus, exposes `aria-invalid="true"`, and references the error through `aria-describedby`. Matching the passwords clears the error and its association. No request is sent for the mismatch. | [#126, P2](https://github.com/seregka23/finance-repo/issues/126) |
| Submit incorrect sign-in credentials                                                     | The actual 401 shows the localized “Invalid email or password.” alert. Focus returns to Email address.                                                                                                                                                                                                | [#125, P2](https://github.com/seregka23/finance-repo/issues/125) |
| Submit a valid registration form for an email that has reached the local throttle        | The actual 429 shows the localized “Too many requests. Please try again later.” alert and moves focus to that alert. In both submission modes, the submit and mode-switch buttons are disabled while the request is pending.                                                                          | [#125, P2](https://github.com/seregka23/finance-repo/issues/125) |
| Switch between sign-in and registration                                                  | The email is retained and both password fields are cleared. Sign-in uses `current-password`. Registration uses `new-password` for both password fields, and the password field references its length hint through `aria-describedby`.                                                                 | [#127, P3](https://github.com/seregka23/finance-repo/issues/127) |

## Reproduce locally

1. Run `npm run build` and `node scripts/verify-access.mjs --serve`. Open the
   printed local origin at `/` or `/accounts?create=1`, and use only synthetic
   credentials. Select the language and viewport you want to test.
2. Open each mode with Enter, then move through the inputs and actions with
   Tab. Inspect the computed outline on each button. Submit the native
   validation examples and check focus and the Network panel.
3. In registration, type two different passwords of 12 or more characters and
   press Enter on Submit. Inspect Confirm password in DevTools, then correct
   either password. In sign-in, submit a synthetic email which has no account
   to reproduce the 401. Use network throttling to observe the pending state.
4. In the disposable fixture, use the same fresh synthetic email for ten
   rejected sign-in attempts. Submit a matching pair of registration passwords
   for that email and inspect the 429 alert and focused element.

The Angular suite passed 63 tests. Fixture startup passed 14 Worker and D1
verification groups, including enforcement of the email and network limits.
The four groups in `node scripts/verify-auth.mjs` passed on desktop and mobile,
including successful registration, session persistence, sign-out, rejection of
the wrong password, and sign-in with the correct password.

## Captures

The captures show test data with the email obscured.

- [English sign-in at 1440 px, focus returned to Email address](issue-94/desktop-invalid-credentials.png)
- [Serbian registration at 320 px, focus on Confirm password](issue-94/mobile-password-mismatch.png)
- [Russian registration at 390 px, focus on the rate-limit alert](issue-94/mobile-rate-limit.png)

## Remaining coverage

The managed Chromium policy `PasswordManagerEnabled=false` disabled password
saving and the add-password control in both headed and headless sessions with
disposable profiles. Field autocomplete metadata was verified. Saving and
filling stored credentials still needs a browser with its password manager
enabled. Use a disposable profile and a synthetic local account for that check.

Resizing each of the nine emulated mobile viewports to 43% height left the
focused Confirm password field outside the visible area. Shift+Tab followed
by Tab brought it back into view in every case. This repeats the original
resize observation. Native mobile keyboards, Safari/WebKit, and screen-reader
announcements were outside this run.
