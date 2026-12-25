import { escapeHtml, type RenderedEmail } from "./password-reset-template.js";

const APP_NAME = "Sonara";

export interface EmailVerificationTemplateInput {
  verifyUrl: string;
  expiresAt: Date;
  /** Injectable for tests. */
  now?: Date;
}

/** "45 minutes" or "24 hours": verification links live much longer than resets. */
function describeValidity(expiresAt: Date, now: Date): string {
  const minutes = Math.max(
    1,
    Math.ceil((expiresAt.getTime() - now.getTime()) / 60_000),
  );
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;

  const hours = Math.ceil(minutes / 60);
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

export function renderEmailVerificationEmail({
  verifyUrl,
  expiresAt,
  now = new Date(),
}: EmailVerificationTemplateInput): RenderedEmail {
  const validity = describeValidity(expiresAt, now);

  const text = [
    `Welcome to ${APP_NAME}! Please confirm this is your email address.`,
    `Open this link to verify it (valid for ${validity}):`,
    "",
    verifyUrl,
    "",
    `If you did not create a ${APP_NAME} account, ignore this email.`,
  ].join("\n");

  const safeUrl = escapeHtml(verifyUrl);
  const html = [
    `<p>Welcome to ${APP_NAME}! Please confirm this is your email address.</p>`,
    `<p><a href="${safeUrl}">Verify my email</a> (valid for ${validity}).</p>`,
    `<p>If the button does not work, paste this link into your browser:<br>${safeUrl}</p>`,
    `<p>If you did not create a ${APP_NAME} account, ignore this email.</p>`,
  ].join("\n");

  return { subject: `Verify your ${APP_NAME} email`, text, html };
}
