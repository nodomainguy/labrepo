# LabRepo Transactional Email Templates

Minimal, Clerk-inspired transactional email templates built as a single source of truth in [`templates.ts`](./templates.ts) and wired into Resend via [`../auth/providers/better-auth/email.ts`](../auth/providers/better-auth/email.ts).

## Design Tokens
- Outer canvas: `#F4F4F5`
- Container: `#FFFFFF`, max-width `600px`, `1px solid #E4E4E7`, `2px` top `#D72C2C` accent, `4px` radius
- Typography: `Inter` with `-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, Arial, sans-serif` fallbacks
- Primary CTA: `#D72C2C` with Outlook desktop VML `<v:roundrect>` fallback
- Footer: `LabRepo / Account Security`
- Compatibility: Table-based layout, inline CSS, hidden preheader, clickable fallback URLs, plain-text alternatives, zero JavaScript, zero gradients.

## Templates

| Template | Subject | Standalone Files | Placeholders |
| --- | --- | --- | --- |
| Email address change approval | `Confirm your LabRepo email address change` | `templates/email-change-approval.{html,txt}` | `{{user_name}}`, `{{old_email}}`, `{{new_email}}`, `{{action_url}}`, `{{expires_in}}` |
| Passwordless magic-link sign-in | `Your secure LabRepo sign-in link` | `templates/magic-link-sign-in.{html,txt}` | `{{user_name}}`, `{{user_email}}`, `{{action_url}}`, `{{expires_in}}` |
| Email verification | `Verify your email address for LabRepo` | `templates/email-verification.{html,txt}` | `{{user_name}}`, `{{user_email}}`, `{{action_url}}`, `{{expires_in}}` |

## Runtime Usage
- `sendVerificationEmail({ to, name, url, expiresIn? })` — default expiry `1 hour` (matches `better-auth@1.5.6` default `3600s`).
- `sendChangeEmailConfirmation({ to, newEmail, name, url, expiresIn? })` — default expiry `1 hour`.
- `sendMagicLinkEmail({ to, name, url, expiresIn? })` — default expiry `15 minutes`.
- All dynamic values are HTML-escaped automatically when rendered via `templates.ts`.

## Regenerating Standalone Files
From `server/`:
```bash
node --import tsx -e "import { writeFileSync, mkdirSync } from 'node:fs'; import { buildEmailChangeApprovalEmail, buildMagicLinkSignInEmail, buildEmailVerificationEmail } from './src/emails/templates.js'; mkdirSync('./src/emails/templates', { recursive: true }); const map = { 'email-change-approval': buildEmailChangeApprovalEmail({ oldEmail: '{{old_email}}', newEmail: '{{new_email}}', name: '{{user_name}}', actionUrl: '{{action_url}}', expiresIn: '{{expires_in}}' }), 'magic-link-sign-in': buildMagicLinkSignInEmail({ userEmail: '{{user_email}}', name: '{{user_name}}', actionUrl: '{{action_url}}', expiresIn: '{{expires_in}}' }), 'email-verification': buildEmailVerificationEmail({ userEmail: '{{user_email}}', name: '{{user_name}}', actionUrl: '{{action_url}}', expiresIn: '{{expires_in}}' }) }; for (const [k, v] of Object.entries(map)) { writeFileSync('./src/emails/templates/' + k + '.html', v.html); writeFileSync('./src/emails/templates/' + k + '.txt', v.text); }"
```
