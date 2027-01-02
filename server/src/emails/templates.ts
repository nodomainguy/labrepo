export interface EmailTemplateResult {
  subject: string;
  html: string;
  text: string;
}

export interface EmailChangeApprovalParams {
  oldEmail: string;
  newEmail: string;
  name?: string | null;
  actionUrl: string;
  expiresIn?: string;
}

export interface MagicLinkSignInParams {
  userEmail: string;
  name?: string | null;
  actionUrl: string;
  expiresIn?: string;
}

export interface EmailVerificationParams {
  userEmail: string;
  name?: string | null;
  actionUrl: string;
  expiresIn?: string;
}

export interface DetailRow {
  label: string;
  value: string;
}

export const EMAIL_THEME = {
  outerBg: '#F4F4F5',
  containerBg: '#FFFFFF',
  border: '#E4E4E7',
  divider: '#EAEAEF',
  accentRed: '#D72C2C',
  accentRedDark: '#B91C1C',
  heading: '#111114',
  body: '#52525B',
  muted: '#71717A',
  detailBg: '#FAFAFA',
  fontStack: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif",
  monoStack: "'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace",
} as const;

export const EMAIL_TEMPLATE_PLACEHOLDERS = {
  emailChangeApproval: [
    '{{user_name}}',
    '{{old_email}}',
    '{{new_email}}',
    '{{action_url}}',
    '{{expires_in}}',
  ],
  magicLinkSignIn: [
    '{{user_name}}',
    '{{user_email}}',
    '{{action_url}}',
    '{{expires_in}}',
  ],
  emailVerification: [
    '{{user_name}}',
    '{{user_email}}',
    '{{action_url}}',
    '{{expires_in}}',
  ],
} as const;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildGreeting(name?: string | null): string {
  const clean = name?.trim();
  return clean ? `Hi ${clean},` : 'Hi,';
}

function renderDetailRowsHtml(rows: DetailRow[]): string {
  if (rows.length === 0) return '';

  const rowsHtml = rows
    .map((row, index) => {
      const isLast = index === rows.length - 1;
      const borderStyle = isLast ? '' : `border-bottom:1px solid ${EMAIL_THEME.divider};`;
      return `
        <tr>
          <td valign="top" style="padding:11px 14px;${borderStyle}width:140px;font-family:${EMAIL_THEME.fontStack};font-size:12px;line-height:1.5;font-weight:500;color:${EMAIL_THEME.muted};vertical-align:top;">
            ${escapeHtml(row.label)}
          </td>
          <td valign="top" style="padding:11px 14px;${borderStyle}font-family:${EMAIL_THEME.fontStack};font-size:13px;line-height:1.5;font-weight:500;color:${EMAIL_THEME.heading};word-break:break-word;overflow-wrap:anywhere;vertical-align:top;">
            ${escapeHtml(row.value)}
          </td>
        </tr>`;
    })
    .join('');

  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;background-color:${EMAIL_THEME.detailBg};border:1px solid ${EMAIL_THEME.border};border-radius:3px;">
      ${rowsHtml}
    </table>`;
}

function renderCtaButtonHtml(label: string, url: string): string {
  const safeLabel = escapeHtml(label);
  const safeUrl = escapeHtml(url);

  // VML roundrect keeps exact padding, background color, and 4px radius in Outlook desktop.
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;mso-table-lspace:0pt;mso-table-rspace:0pt;">
      <tr>
        <td align="center" bgcolor="${EMAIL_THEME.accentRed}" style="border-radius:4px;background-color:${EMAIL_THEME.accentRed};">
          <!--[if mso]>
          <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${safeUrl}" style="height:42px;v-text-anchor:middle;width:230px;" arcsize="10%" stroke="f" fillcolor="${EMAIL_THEME.accentRed}">
            <w:anchorlock/>
            <center style="color:#FFFFFF;font-family:Arial,sans-serif;font-size:14px;font-weight:600;">${safeLabel}</center>
          </v:roundrect>
          <![endif]-->
          <!--[if !mso]><!-- -->
          <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" class="lr-btn" style="display:inline-block;padding:12px 22px;font-family:${EMAIL_THEME.fontStack};font-size:14px;font-weight:600;line-height:18px;color:#FFFFFF;text-decoration:none;background-color:${EMAIL_THEME.accentRed};border:1px solid ${EMAIL_THEME.accentRed};border-radius:4px;-webkit-text-size-adjust:none;">
            ${safeLabel}
          </a>
          <!--<![endif]-->
        </td>
      </tr>
    </table>`;
}

export function renderLabRepoEmailLayout(params: {
  subject: string;
  preheader: string;
  heading: string;
  greeting: string;
  introParagraphs: string[];
  details?: DetailRow[];
  ctaLabel: string;
  ctaUrl: string;
  securityNote: string;
  expiryAndUnrequestedNote: string;
}): string {
  const safeSubject = escapeHtml(params.subject);
  const safePreheader = escapeHtml(params.preheader);
  const safeHeading = escapeHtml(params.heading);
  const safeGreeting = escapeHtml(params.greeting);
  const safeUrl = escapeHtml(params.ctaUrl);
  const safeSecurity = escapeHtml(params.securityNote);
  const safeExpiry = escapeHtml(params.expiryAndUnrequestedNote);

  const introHtml = params.introParagraphs
    .map(
      (paragraph) => `
        <p style="margin:0 0 14px;font-family:${EMAIL_THEME.fontStack};font-size:14.5px;line-height:1.65;color:${EMAIL_THEME.body};">
          ${paragraph}
        </p>`
    )
    .join('');

  const detailsBlock =
    params.details && params.details.length > 0
      ? `
      <tr>
        <td style="padding:8px 0 24px;">
          ${renderDetailRowsHtml(params.details)}
        </td>
      </tr>`
      : '';

  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <meta name="x-apple-disable-message-reformatting" />
  <meta name="format-detection" content="telephone=no,address=no,email=no,date=no,url=no" />
  <meta name="color-scheme" content="light" />
  <meta name="supported-color-schemes" content="light" />
  <title>${safeSubject}</title>
  <!--[if !mso]><!-->
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <!--<![endif]-->
  <!--[if mso]>
  <noscript>
    <xml>
      <o:OfficeDocumentSettings>
        <o:AllowPNG/>
        <o:PixelsPerInch>96</o:PixelsPerInch>
      </o:OfficeDocumentSettings>
    </xml>
  </noscript>
  <![endif]-->
  <style type="text/css">
    body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    img { -ms-interpolation-mode: bicubic; border: 0; height: auto; line-height: 100%; outline: none; text-decoration: none; }
    body { margin: 0 !important; padding: 0 !important; width: 100% !important; background-color: ${EMAIL_THEME.outerBg}; }
    a[x-apple-data-detectors] { color: inherit !important; text-decoration: none !important; font-size: inherit !important; font-family: inherit !important; font-weight: inherit !important; line-height: inherit !important; }
    .lr-btn:hover { background-color: ${EMAIL_THEME.accentRedDark} !important; border-color: ${EMAIL_THEME.accentRedDark} !important; }
    @media only screen and (max-width: 620px) {
      .lr-outer { padding: 20px 12px !important; }
      .lr-card { width: 100% !important; }
      .lr-inner { padding: 28px 20px 24px !important; }
      .lr-footer-cell { padding: 16px 20px 24px !important; }
      .lr-heading { font-size: 20px !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:${EMAIL_THEME.outerBg};font-family:${EMAIL_THEME.fontStack};color:${EMAIL_THEME.heading};">
  <!-- Hidden preheader preview text -->
  <div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">
    ${safePreheader}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
  </div>

  <!-- Full-width light grey canvas -->
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" bgcolor="${EMAIL_THEME.outerBg}" style="width:100%;border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;background-color:${EMAIL_THEME.outerBg};">
    <tr>
      <td align="center" class="lr-outer" style="padding:40px 16px;">
        <!--[if mso]>
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" align="center" style="width:600px;">
        <tr>
        <td>
        <![endif]-->
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" class="lr-card" bgcolor="${EMAIL_THEME.containerBg}" style="width:100%;max-width:600px;margin:0 auto;border-collapse:separate;mso-table-lspace:0pt;mso-table-rspace:0pt;background-color:${EMAIL_THEME.containerBg};border:1px solid ${EMAIL_THEME.border};border-top:2px solid ${EMAIL_THEME.accentRed};border-radius:4px;">
          <tr>
            <td class="lr-inner" style="padding:36px 40px 32px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;mso-table-lspace:0pt;mso-table-rspace:0pt;">
                <!-- 1. LabRepo lowercase wordmark -->
                <tr>
                  <td align="left" style="padding:0 0 20px;">
                    <span style="font-family:${EMAIL_THEME.fontStack};font-size:20px;font-weight:700;letter-spacing:-0.045em;line-height:1;color:${EMAIL_THEME.heading};text-transform:lowercase;">labrepo</span>
                  </td>
                </tr>

                <!-- 2. Thin horizontal divider -->
                <tr>
                  <td style="padding:0;border-top:1px solid ${EMAIL_THEME.divider};font-size:1px;line-height:1px;">&nbsp;</td>
                </tr>

                <!-- 3. Clear, descriptive heading -->
                <tr>
                  <td align="left" style="padding:28px 0 14px;">
                    <h1 class="lr-heading" style="margin:0;font-family:${EMAIL_THEME.fontStack};font-size:22px;font-weight:600;line-height:1.3;letter-spacing:-0.02em;color:${EMAIL_THEME.heading};">
                      ${safeHeading}
                    </h1>
                  </td>
                </tr>

                <!-- 4. Personalised greeting -->
                <tr>
                  <td align="left" style="padding:0 0 12px;">
                    <p style="margin:0;font-family:${EMAIL_THEME.fontStack};font-size:14.5px;line-height:1.6;color:${EMAIL_THEME.heading};">
                      ${safeGreeting}
                    </p>
                  </td>
                </tr>

                <!-- 5. Concise explanation -->
                <tr>
                  <td align="left" style="padding:0 0 10px;">
                    ${introHtml}
                  </td>
                </tr>

                <!-- 6. Structured account/request details -->
                ${detailsBlock}

                <!-- 7. Single primary LabRepo red CTA button -->
                <tr>
                  <td align="left" style="padding:0 0 24px;">
                    ${renderCtaButtonHtml(params.ctaLabel, params.ctaUrl)}
                  </td>
                </tr>

                <!-- 8. Fallback clickable URL -->
                <tr>
                  <td align="left" style="padding:0 0 24px;">
                    <p style="margin:0 0 6px;font-family:${EMAIL_THEME.fontStack};font-size:12.5px;line-height:1.5;color:${EMAIL_THEME.muted};">
                      If the button above does not work, copy and paste this link into your browser:
                    </p>
                    <p style="margin:0;font-family:${EMAIL_THEME.monoStack};font-size:12px;line-height:1.55;word-break:break-all;overflow-wrap:anywhere;">
                      <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="color:${EMAIL_THEME.accentRed};text-decoration:underline;">${safeUrl}</a>
                    </p>
                  </td>
                </tr>

                <!-- Divider before security & expiry notes -->
                <tr>
                  <td style="padding:0;border-top:1px solid ${EMAIL_THEME.divider};font-size:1px;line-height:1px;">&nbsp;</td>
                </tr>

                <!-- 9. Security explanation -->
                <tr>
                  <td align="left" style="padding:20px 0 10px;">
                    <p style="margin:0;font-family:${EMAIL_THEME.fontStack};font-size:13px;line-height:1.6;color:${EMAIL_THEME.body};">
                      ${safeSecurity}
                    </p>
                  </td>
                </tr>

                <!-- 10. Expiry and unrequested activity guidance -->
                <tr>
                  <td align="left" style="padding:0;">
                    <p style="margin:0;font-family:${EMAIL_THEME.fontStack};font-size:13px;line-height:1.6;color:${EMAIL_THEME.muted};">
                      ${safeExpiry}
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- 11. Minimal footer -->
          <tr>
            <td align="left" class="lr-footer-cell" style="padding:16px 40px 24px;border-top:1px solid ${EMAIL_THEME.divider};background-color:${EMAIL_THEME.detailBg};border-radius:0 0 3px 3px;">
              <p style="margin:0;font-family:${EMAIL_THEME.fontStack};font-size:12px;line-height:1.5;color:${EMAIL_THEME.muted};">
                LabRepo / Account Security
              </p>
            </td>
          </tr>
        </table>
        <!--[if mso]>
        </td>
        </tr>
        </table>
        <![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * 1. Email address change approval
 * Sent to the current (old) email address before sending a verification link to the new address.
 */
export function buildEmailChangeApprovalEmail(
  params: EmailChangeApprovalParams
): EmailTemplateResult {
  const subject = 'Confirm your LabRepo email address change';
  const expiresIn = params.expiresIn?.trim() || '1 hour';
  const greeting = buildGreeting(params.name);
  const safeOld = escapeHtml(params.oldEmail);
  const safeNew = escapeHtml(params.newEmail);

  const securityNote = `Approving this request authorises LabRepo to send a separate verification link to ${params.newEmail}. Your login email address will not change until the new address has been successfully verified.`;
  const expiryAndUnrequestedNote = `This approval link expires in ${expiresIn}. If you did not request this email change, you can safely ignore this message — your current login email will remain unchanged, and we recommend reviewing your password and active sessions.`;

  const text = [
    'labrepo',
    '----------------------------------------',
    '',
    'Confirm your email address change',
    '',
    greeting,
    '',
    `A request was made to change the login email address for your LabRepo account from ${params.oldEmail} to ${params.newEmail}.`,
    '',
    `Current email: ${params.oldEmail}`,
    `New email: ${params.newEmail}`,
    `Expires in: ${expiresIn}`,
    '',
    `Approve email change: ${params.actionUrl}`,
    '',
    securityNote,
    '',
    expiryAndUnrequestedNote,
    '',
    '----------------------------------------',
    'LabRepo / Account Security',
  ].join('\n');

  const html = renderLabRepoEmailLayout({
    subject,
    preheader: `Approve the request to change your LabRepo login email to ${params.newEmail}.`,
    heading: 'Confirm your email address change',
    greeting,
    introParagraphs: [
      `A request was made to change the login email address associated with your LabRepo account from <strong style="font-weight:600;color:${EMAIL_THEME.heading};">${safeOld}</strong> to <strong style="font-weight:600;color:${EMAIL_THEME.heading};">${safeNew}</strong>.`,
      'Please confirm below if you initiated this request.',
    ],
    details: [
      { label: 'Current email', value: params.oldEmail },
      { label: 'New email', value: params.newEmail },
      { label: 'Expires in', value: expiresIn },
    ],
    ctaLabel: 'Approve email change',
    ctaUrl: params.actionUrl,
    securityNote,
    expiryAndUnrequestedNote,
  });

  return { subject, html, text };
}

/**
 * 2. Passwordless magic-link sign-in
 */
export function buildMagicLinkSignInEmail(
  params: MagicLinkSignInParams
): EmailTemplateResult {
  const subject = 'Your secure LabRepo sign-in link';
  const expiresIn = params.expiresIn?.trim() || '15 minutes';
  const greeting = buildGreeting(params.name);
  const safeEmail = escapeHtml(params.userEmail);

  const securityNote =
    'Clicking the button above authenticates your session in LabRepo on the browser or device where you open it. This link is intended for your use only — do not forward or share this email with anyone, as anyone with the link can sign in to your account.';
  const expiryAndUnrequestedNote = `This sign-in link expires in ${expiresIn} and can only be used once. If you did not request a sign-in link, you can safely ignore this email — no one can access your account without opening this link.`;

  const text = [
    'labrepo',
    '----------------------------------------',
    '',
    'Sign in to LabRepo',
    '',
    greeting,
    '',
    `A passwordless sign-in was requested for your LabRepo account (${params.userEmail}).`,
    '',
    `Account email: ${params.userEmail}`,
    `Expires in: ${expiresIn}`,
    '',
    `Sign in to LabRepo: ${params.actionUrl}`,
    '',
    securityNote,
    '',
    expiryAndUnrequestedNote,
    '',
    '----------------------------------------',
    'LabRepo / Account Security',
  ].join('\n');

  const html = renderLabRepoEmailLayout({
    subject,
    preheader: `Use this secure link to sign in to LabRepo. Expires in ${expiresIn}.`,
    heading: 'Sign in to LabRepo',
    greeting,
    introParagraphs: [
      `A passwordless sign-in was requested for <strong style="font-weight:600;color:${EMAIL_THEME.heading};">${safeEmail}</strong>. Use the button below to complete signing in without entering a password.`,
    ],
    details: [
      { label: 'Account email', value: params.userEmail },
      { label: 'Expires in', value: expiresIn },
    ],
    ctaLabel: 'Sign in to LabRepo',
    ctaUrl: params.actionUrl,
    securityNote,
    expiryAndUnrequestedNote,
  });

  return { subject, html, text };
}

/**
 * 3. Email verification
 */
export function buildEmailVerificationEmail(
  params: EmailVerificationParams
): EmailTemplateResult {
  const subject = 'Verify your email address for LabRepo';
  const expiresIn = params.expiresIn?.trim() || '1 hour';
  const greeting = buildGreeting(params.name);
  const safeEmail = escapeHtml(params.userEmail);

  const securityNote =
    'Verifying your email address confirms that you own it, completes your LabRepo account registration, activates full access to your workspace, and enables account recovery and security notifications.';
  const expiryAndUnrequestedNote = `This verification link expires in ${expiresIn}. If you did not create a LabRepo account or request this verification, you can safely ignore this email and no action will be taken.`;

  const text = [
    'labrepo',
    '----------------------------------------',
    '',
    'Verify your email address',
    '',
    greeting,
    '',
    `Please verify ${params.userEmail} to confirm ownership of your email address and complete your LabRepo account registration.`,
    '',
    `Account email: ${params.userEmail}`,
    `Expires in: ${expiresIn}`,
    '',
    `Verify email address: ${params.actionUrl}`,
    '',
    securityNote,
    '',
    expiryAndUnrequestedNote,
    '',
    '----------------------------------------',
    'LabRepo / Account Security',
  ].join('\n');

  const html = renderLabRepoEmailLayout({
    subject,
    preheader: `Confirm ownership of ${params.userEmail} to finish setting up your LabRepo account.`,
    heading: 'Verify your email address',
    greeting,
    introParagraphs: [
      `Please verify <strong style="font-weight:600;color:${EMAIL_THEME.heading};">${safeEmail}</strong> to confirm ownership of this address and complete your LabRepo account registration.`,
    ],
    details: [
      { label: 'Account email', value: params.userEmail },
      { label: 'Expires in', value: expiresIn },
    ],
    ctaLabel: 'Verify email address',
    ctaUrl: params.actionUrl,
    securityNote,
    expiryAndUnrequestedNote,
  });

  return { subject, html, text };
}
