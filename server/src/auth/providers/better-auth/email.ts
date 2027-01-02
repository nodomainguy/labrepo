import { Resend } from 'resend';
import {
  buildEmailChangeApprovalEmail,
  buildEmailVerificationEmail,
  buildMagicLinkSignInEmail,
} from '../../../emails/templates.js';

let cachedClient: Resend | null = null;
let cachedApiKey = '';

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

export async function sendVerificationEmail(params: {
  to: string;
  name?: string | null;
  url: string;
  expiresIn?: string;
}): Promise<void> {
  const rendered = buildEmailVerificationEmail({
    userEmail: params.to,
    name: params.name,
    actionUrl: params.url,
    expiresIn: params.expiresIn,
  });

  await sendEmail({
    to: params.to,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
  });
}

export async function sendChangeEmailConfirmation(params: {
  to: string;
  newEmail: string;
  name?: string | null;
  url: string;
  expiresIn?: string;
}): Promise<void> {
  const rendered = buildEmailChangeApprovalEmail({
    oldEmail: params.to,
    newEmail: params.newEmail,
    name: params.name,
    actionUrl: params.url,
    expiresIn: params.expiresIn,
  });

  await sendEmail({
    to: params.to,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
  });
}

export async function sendMagicLinkEmail(params: {
  to: string;
  name?: string | null;
  url: string;
  expiresIn?: string;
}): Promise<void> {
  const rendered = buildMagicLinkSignInEmail({
    userEmail: params.to,
    name: params.name,
    actionUrl: params.url,
    expiresIn: params.expiresIn,
  });

  await sendEmail({
    to: params.to,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
  });
}
