import { Resend } from 'resend';

let cachedClient: Resend | null = null;
let cachedApiKey = '';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getResendConfig() {
  const apiKey = process.env.RESEND_API_KEY?.trim() || '';
  const from = process.env.RESEND_FROM?.trim() || '';
  return { apiKey, from };
}

export function isEmailTransportConfigured(): boolean {
  const { apiKey, from } = getResendConfig();
  return Boolean(apiKey && from);
}

function getResendClient(): { client: Resend; from: string } {
  const cfg = getResendConfig();
  if (!cfg.apiKey || !cfg.from) {
    throw new Error(
      'Email delivery is not configured. Set RESEND_API_KEY and RESEND_FROM in your environment.'
    );
  }

  if (!cachedClient || cachedApiKey !== cfg.apiKey) {
    cachedClient = new Resend(cfg.apiKey);
    cachedApiKey = cfg.apiKey;
  }

  return { client: cachedClient, from: cfg.from };
}

async function sendEmail(params: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<void> {
  const { client, from } = getResendClient();
  const { error } = await client.emails.send({
    from,
    to: params.to,
    subject: params.subject,
    text: params.text,
    html: params.html,
  });

  if (error) {
    throw new Error(error.message || 'Failed to send email via Resend.');
  }
}

function renderEmailLayout(params: {
  kicker: string;
  title: string;
  bodyHtml: string;
  ctaLabel: string;
  ctaUrl: string;
  footnote: string;
}): string {
  const safeUrl = escapeHtml(params.ctaUrl);
  return `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#fafafa;font-family:Inter,system-ui,-apple-system,sans-serif;color:#09090b;">
    <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #09090b;padding:28px;">
      <div style="font-family:'JetBrains Mono',ui-monospace,monospace;font-size:10px;font-weight:700;letter-spacing:0.14em;color:#dc2626;text-transform:uppercase;">
        ${escapeHtml(params.kicker)}
      </div>
      <h1 style="margin:10px 0 12px;font-size:22px;font-weight:800;letter-spacing:-0.03em;line-height:1.2;">
        ${escapeHtml(params.title)}
      </h1>
      <div style="font-size:14px;line-height:1.6;color:#3f3f46;margin-bottom:22px;">
        ${params.bodyHtml}
      </div>
      <a href="${safeUrl}" style="display:inline-block;background:#dc2626;color:#ffffff;text-decoration:none;font-size:13.5px;font-weight:700;padding:11px 18px;border:1px solid #dc2626;">
        ${escapeHtml(params.ctaLabel)}
      </a>
      <p style="margin:20px 0 0;font-size:12px;line-height:1.5;color:#71717a;word-break:break-all;">
        If the button does not work, open this link:<br />
        <a href="${safeUrl}" style="color:#09090b;">${safeUrl}</a>
      </p>
      <hr style="border:none;border-top:1px solid #e4e4e7;margin:22px 0 14px;" />
      <p style="margin:0;font-size:11.5px;color:#71717a;">
        ${escapeHtml(params.footnote)}
      </p>
    </div>
  </body>
</html>`;
}

export async function sendVerificationEmail(params: {
  to: string;
  name?: string | null;
  url: string;
}): Promise<void> {
  const greeting = params.name ? `Hi ${escapeHtml(params.name)},` : 'Hi,';

  await sendEmail({
    to: params.to,
    subject: 'Verify your email address — labrepo',
    text: `Verify your email address for labrepo by opening this link:\n\n${params.url}\n\nIf you did not request this, you can safely ignore this email.`,
    html: renderEmailLayout({
      kicker: 'LABREPO / EMAIL VERIFICATION',
      title: 'Verify your email address',
      bodyHtml: `<p style="margin:0 0 10px;">${greeting}</p><p style="margin:0;">Click below to confirm <strong>${escapeHtml(params.to)}</strong> for your labrepo account.</p>`,
      ctaLabel: 'Verify Email',
      ctaUrl: params.url,
      footnote: 'If you did not request this email verification, you can safely ignore this message.',
    }),
  });
}

export async function sendChangeEmailConfirmation(params: {
  to: string;
  newEmail: string;
  name?: string | null;
  url: string;
}): Promise<void> {
  const greeting = params.name ? `Hi ${escapeHtml(params.name)},` : 'Hi,';

  await sendEmail({
    to: params.to,
    subject: 'Confirm your email change — labrepo',
    text: `A request was made to change your labrepo email address from ${params.to} to ${params.newEmail}.\n\nApprove this change by opening:\n\n${params.url}\n\nAfter approval, we will send a verification link to ${params.newEmail}. If you did not request this, ignore this email.`,
    html: renderEmailLayout({
      kicker: 'LABREPO / SECURITY',
      title: 'Confirm your email change',
      bodyHtml: `<p style="margin:0 0 10px;">${greeting}</p><p style="margin:0;">We received a request to change your labrepo login email from <strong>${escapeHtml(params.to)}</strong> to <strong>${escapeHtml(params.newEmail)}</strong>. Approve below to send a verification link to your new address.</p>`,
      ctaLabel: 'Approve Email Change',
      ctaUrl: params.url,
      footnote: 'If you did not request this change, ignore this email and consider updating your password.',
    }),
  });
}
