import { describe, expect, it } from "vitest";

import { InvalidVerificationTokenError } from "../../src/modules/auth/errors/auth.errors.js";
import { ProviderEmailVerificationMailer } from "../../src/shared/mail/email-verification-mailer.js";
import { renderEmailVerificationEmail } from "../../src/shared/mail/email-verification-template.js";
import type {
  MailMessage,
  MailProvider,
} from "../../src/shared/mail/mail-provider.js";

const NOW = new Date("2026-01-01T12:00:00.000Z");
const inMinutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const URL_OK = "https://app.test/verify-email#token=abc_DEF-123";

const render = (verifyUrl = URL_OK, minutes = 24 * 60) =>
  renderEmailVerificationEmail({
    verifyUrl,
    expiresAt: inMinutes(minutes),
    now: NOW,
  });

class RecordingProvider implements MailProvider {
  public readonly sent: MailMessage[] = [];
  public async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
  }
}

describe("renderEmailVerificationEmail", () => {
  it("puts the link and the validity in the text and the html", () => {
    const mail = render();

    expect(mail.subject).toBe("Verify your Sonara email");
    expect(mail.text).toContain(URL_OK);
    expect(mail.text).toContain("valid for 24 hours");
    expect(mail.html).toContain(`href="${URL_OK}"`);
    expect(mail.html).toContain("valid for 24 hours");
  });

  it("describes validity in minutes below an hour and hours above", () => {
    expect(render(URL_OK, 1).text).toContain("valid for 1 minute)");
    expect(render(URL_OK, 45).text).toContain("valid for 45 minutes)");
    expect(render(URL_OK, 60).text).toContain("valid for 1 hour)");
    expect(render(URL_OK, 61).text).toContain("valid for 2 hours)");
    expect(render(URL_OK, 0).text).toContain("valid for 1 minute)");
    expect(render(URL_OK, -5).text).toContain("valid for 1 minute)");
  });

  it("escapes the link in the html but keeps it raw in the text", () => {
    const hostile = `https://app.test/verify-email#token="><script>alert('x')</script>&`;
    const mail = render(hostile);

    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain(
      "&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;&amp;",
    );
    expect(mail.text).toContain(hostile);
  });

  it("produces well-formed paragraphs", () => {
    const { html } = render();
    const opens = html.match(/<p>/g) ?? [];
    const closes = html.match(/<\/p>/g) ?? [];

    expect(opens.length).toBe(4);
    expect(closes.length).toBe(4);
    for (const line of html.split("\n")) {
      expect(line.startsWith("<p>")).toBe(true);
      expect(line.endsWith("</p>")).toBe(true);
    }
    expect(html).toContain("<br>");
    expect(html).not.toMatch(/<b>/);
  });
});

describe("ProviderEmailVerificationMailer", () => {
  const email = {
    to: "listener@example.test",
    verifyUrl: URL_OK,
    expiresAt: inMinutes(24 * 60),
  };

  it("renders the email and hands it to the provider", async () => {
    const provider = new RecordingProvider();
    await new ProviderEmailVerificationMailer(
      provider,
      () => NOW,
    ).sendEmailVerification(email);

    expect(provider.sent).toHaveLength(1);
    const [sent] = provider.sent;
    expect(sent.to).toBe(email.to);
    expect(sent.subject).toBe("Verify your Sonara email");
    expect(sent.text).toContain("valid for 24 hours");
    expect(sent.html).toContain(`href="${URL_OK}"`);
  });

  it.each(["a@example.test\r\nBcc: x@evil.test", "a@example.test\nBcc: x"])(
    "refuses a recipient with a line break (%j) and sends nothing",
    async (to) => {
      const provider = new RecordingProvider();
      const mailer = new ProviderEmailVerificationMailer(provider, () => NOW);

      await expect(
        mailer.sendEmailVerification({ ...email, to }),
      ).rejects.toThrow("Invalid recipient: line breaks are not allowed");
      expect(provider.sent).toHaveLength(0);
    },
  );

  it("propagates provider failures to the caller", async () => {
    const failing: MailProvider = {
      send: () => Promise.reject(new Error("smtp down")),
    };
    await expect(
      new ProviderEmailVerificationMailer(
        failing,
        () => NOW,
      ).sendEmailVerification(email),
    ).rejects.toThrow("smtp down");
  });
});

describe("InvalidVerificationTokenError", () => {
  it("is a 400 with a stable code and one message for every cause", () => {
    const error = new InvalidVerificationTokenError();
    expect(error.statusCode).toBe(400);
    expect(error.code).toBe("INVALID_VERIFICATION_TOKEN");
    expect(error.message).toBe(
      "This verification link is invalid or has expired",
    );
  });
});
