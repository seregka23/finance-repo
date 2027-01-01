# Public welcome and authentication

The public welcome panel follows [DESIGN.md](../../DESIGN.md) and the saved
[Family Finance design reference](../design/family-finance-design.html). It
provides registration, sign-in, email confirmation and password recovery within
the existing application shell. Signed-in navigation and Profile appear only
with a valid session. Deployment and account security details are in the
[authentication guide](../authentication.md).

## Forms and feedback

The welcome panel offers **Sign in** and **Create account**. Forms use labeled
email and password fields, native required and email validation, and browser
autocomplete hints. Email is limited to 254 characters. Passwords allow 12 to
128 characters for registration and recovery, and up to 128 characters for
sign-in. Registration requires matching password confirmation. The password
length hint is associated with its field for assistive technology.

Registration and recovery request an email link that expires after 15 minutes.
Opening the link alone does not change account state. The user completes a
confirmation or reset form. If the confirmation cookie is unavailable, the form
asks for the original password. No session is created before registration or
email confirmation completes, and pending accounts cannot use household
features. Recovery requires an eligible verified account and a valid recovery
link. It updates the password, revokes all existing sessions and does not
automatically sign the user in.

While a request is pending, the submit action is disabled and shows **Please
wait…**. Authentication errors appear in the form with `role="alert"`. A
session expiry clears the signed-in session and shows a sign-in notice. Broader
workspace loading errors offer Retry and Reload page. Configuration errors show
a temporary unavailability message and a retry action.

## Sessions and invitations

A valid session is restored after refresh. Sign out returns the user to the
public welcome panel after success. If sign out fails, the error appears and the
current UI is retained.

An invitation link's token is removed from the URL and kept in session storage
while the visitor signs in or registers. The panel asks the visitor to use the
invited email. Signed-in visitors can accept or dismiss the invitation.
Acceptance refreshes the selected household. Dismissal clears the invitation.
Failures keep the invitation available and show an alert. Possession of the
secret link and a matching account email are required.

## Visual and responsive behavior

A nonblocking **We use cookies** notice explains that cookies keep users signed
in and help confirm their email. **Got it** dismisses the notice. Dismissal is
remembered in local storage when available.

The panel uses the existing white surfaces, pale background, navy text, indigo
actions, typography and rounded geometry. On desktop it centers a compact form
in the content area. At 680px and below, it uses 24px padding and 16px vertical
margin within the shell's 15px side gutters. Forms remain single-column with
full-width fields and submit actions. Welcome actions wrap when needed.

Keyboard focus uses the shared indigo outline with a 2px stroke and 3px offset.
Field boundaries use the welcome form's muted border color. Existing narrow
screen shell behavior is retained.
