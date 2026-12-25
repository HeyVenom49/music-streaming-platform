import pino from "pino";
import { describe, expect, it, vi } from "vitest";

import {
  createMailProvider,
  LogMailProvider,
  type MailMessage,
  type MailProvider,
} from "../../src/shared/mail/mail-provider.js";
import { ProviderPasswordResetMailer } from "../../src/shared/mail/password-reset-mailer.js";
import { renderPasswordResetEmail } from "../../src/shared/mail/password-reset-template.js";

const NOW = new Date("2026-01-01T12:00:00.000Z");
const inMinutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const URL_OK = "https://app.test/reset-password#token=abc_DEF-123";

/** Collects what the logger writes, as parsed JSON. */
function captureLogger() {
  const lines: Record<string, unknown>[] = [];
  const logger = pino(
    { level: "debug" },
    {
      write: (line: string) =>
        void lines.push(JSON.parse(line) as Record<string, unknown>),
    },
  );
  return { logger, lines };
}

describe("renderPasswordResetEmail", () => {
  const render = (resetUrl = URL_OK, minutes = 30) =>
    renderPasswordResetEmail({
      resetUrl,
      expiresAt: inMinutes(minutes),
      now: NOW,
    });

  it("puts the link and the validity in the text and the html", () => {
    const mail = render();

    expect(mail.subject).toBe("Reset your Sonara password");
    expect(mail.text).toContain(URL_OK);
    expect(mail.text).toContain("valid for 30 minutes");
    expect(mail.html).toContain(`href="${URL_OK}"`);
    expect(mail.html).toContain("valid for 30 minutes");
  });

  it("uses the singular for one minute and never says less than one", () => {
    expect(render(URL_OK, 1).text).toContain("valid for 1 minute)");
    expect(render(URL_OK, 0).text).toContain("valid for 1 minute)");
    expect(render(URL_OK, -5).text).toContain("valid for 1 minute)");
  });

  it("rounds partial minutes up", () => {
    const mail = renderPasswordResetEmail({
      resetUrl: URL_OK,
      expiresAt: new Date(NOW.getTime() + 90_000),
      now: NOW,
    });
    expect(mail.text).toContain("valid for 2 minutes");
  });

  it("escapes EVERY html-special character in the link, not just the first", () => {
    const hostile =
      "https://x.test/?a=1&b=2&c=<script>\"><img src=x onerror=1>'";

    const { html, text } = render(hostile);

    // No raw special characters survive anywhere in the html...
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain('"><');
    expect(html).not.toMatch(/&(?!amp;|lt;|gt;|quot;|#39;)/);
    // ...and the attribute is still exactly one well-formed href.
    expect(html.match(/href="/g)).toHaveLength(1);
    expect(html).toContain("a=1&amp;b=2&amp;c=&lt;script&gt;&quot;&gt;");
    // The plain-text part is not html and stays untouched.
    expect(text).toContain(hostile);
  });

  it("produces well-formed paragraphs", () => {
    const { html } = render();
    expect(html.match(/<p>/g)?.length).toBe(html.match(/<\/p>/g)?.length);
  });
});

describe("ProviderPasswordResetMailer", () => {
  const setup = () => {
    const send = vi.fn<MailProvider["send"]>().mockResolvedValue(undefined);
    const mailer = new ProviderPasswordResetMailer({ send }, () => NOW);
    return { send, mailer };
  };

  it("sends one message to the recipient through the provider", async () => {
    const { send, mailer } = setup();

    await mailer.sendPasswordReset({
      to: "user@example.com",
      resetUrl: URL_OK,
      expiresAt: inMinutes(30),
    });

    expect(send).toHaveBeenCalledOnce();
    const message = send.mock.calls[0]?.[0];
    expect(message).toMatchObject({
      to: "user@example.com",
      subject: "Reset your Sonara password",
    });
    expect(message?.text).toContain(URL_OK);
    expect(message?.html).toContain(URL_OK);
  });

  it.each(["a@example.com\r\nBcc: evil@example.com", "a@example.com\nX: y"])(
    "refuses a recipient with a line break (header injection): %j",
    async (to) => {
      const { send, mailer } = setup();

      await expect(
        mailer.sendPasswordReset({
          to,
          resetUrl: URL_OK,
          expiresAt: inMinutes(30),
        }),
      ).rejects.toThrow(/line breaks/);
      expect(send).not.toHaveBeenCalled();
    },
  );

  it("passes a provider failure to the caller", async () => {
    const send = vi
      .fn<MailProvider["send"]>()
      .mockRejectedValue(new Error("provider down"));
    const mailer = new ProviderPasswordResetMailer({ send }, () => NOW);

    await expect(
      mailer.sendPasswordReset({
        to: "user@example.com",
        resetUrl: URL_OK,
        expiresAt: inMinutes(30),
      }),
    ).rejects.toThrow("provider down");
  });
});

/**
 * What every MailProvider must satisfy. A future provider (SMTP, Resend...)
 * adds itself to `providers` with a fake that can succeed or fail.
 */
describe.each([
  {
    name: "LogMailProvider",
    make: () => {
      const { logger, lines } = captureLogger();
      return {
        provider: new LogMailProvider(logger),
        delivered: () => lines.length,
      };
    },
  },
])("MailProvider contract: $name", ({ make }) => {
  const message = (): MailMessage => ({
    to: "user@example.com",
    subject: "Hello",
    text: "Body text",
    html: "<p>Body</p>",
  });

  it("resolves for a valid message", async () => {
    const { provider, delivered } = make();

    await expect(provider.send(message())).resolves.toBeUndefined();
    expect(delivered()).toBe(1);
  });

  it("does not modify the message it was given", async () => {
    const { provider } = make();
    const original = message();
    const copy = structuredClone(original);

    await provider.send(original);

    expect(original).toEqual(copy);
  });
});

describe("LogMailProvider", () => {
  it("logs recipient, subject and text (development only)", async () => {
    const { logger, lines } = captureLogger();

    await new LogMailProvider(logger).send({
      to: "user@example.com",
      subject: "Hello",
      text: "Body text",
    });

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      level: 40,
      to: "user@example.com",
      subject: "Hello",
      text: "Body text",
      msg: "[dev mail] Email not sent (log transport)",
    });
  });
});

describe("createMailProvider", () => {
  it("returns the log provider for MAIL_TRANSPORT=log", () => {
    const provider = createMailProvider(
      { MAIL_TRANSPORT: "log" },
      pino({ level: "silent" }),
    );
    expect(provider).toBeInstanceOf(LogMailProvider);
  });

  it("fails loudly for an unknown transport instead of guessing", () => {
    expect(() =>
      createMailProvider(
        { MAIL_TRANSPORT: "carrier-pigeon" as "log" },
        pino({ level: "silent" }),
      ),
    ).toThrow(/Unsupported MAIL_TRANSPORT: carrier-pigeon/);
  });
});
