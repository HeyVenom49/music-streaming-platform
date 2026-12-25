const APP_NAME = "Sonara";

export interface PasswordResetTemplateInput {
  resetUrl: string;
  expiresAt: Date;
  /** Injectable for tests. */
  now?: Date;
}

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

const HTML_ESCAPE: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPE[char] ?? char);
}

export function renderPasswordResetEmail({
  resetUrl,
  expiresAt,
  now = new Date(),
}: PasswordResetTemplateInput): RenderedEmail {
  const minutes = Math.max(
    1,
    Math.ceil((expiresAt.getTime() - now.getTime()) / 60_000),
  );
  const validity = `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;

  const text = [
    `We received a request to reset your ${APP_NAME} password.`,
    `Open this link to choose a new one (valid for ${validity}):`,
    "",
    resetUrl,
    "",
    "If you did not ask for this, ignore this email. Your password will not change.",
  ].join("\n");

  const safeUrl = escapeHtml(resetUrl);
  const html = [
    `<p>We received a request to reset your ${APP_NAME} password.</p>`,
    `<p><a href="${safeUrl}">Choose a new password</a> (valid for ${validity}).</p>`,
    `<p>If the button does not work, paste this link into your browser:<br>${safeUrl}</p>`,
    "<p>If you did not ask for this, ignore this email. Your password will not change.</p>",
  ].join("\n");

  return { subject: `Reset your ${APP_NAME} password`, text, html };
}
