import nodemailer from "nodemailer";

export async function sendConfirmationEmail({
  to,
  subject,
  body,
  integration = null,
  decryptSecretFn = null,
  transportFactory = null,
} = {}) {
  let config = null;

  const envConfig = {
    host: process.env.OTOVOICE_SMTP_HOST,
    port: process.env.OTOVOICE_SMTP_PORT
      ? Number(process.env.OTOVOICE_SMTP_PORT)
      : undefined,
    user: process.env.OTOVOICE_SMTP_USER,
    pass: process.env.OTOVOICE_SMTP_PASS,
    secure: process.env.OTOVOICE_SMTP_SECURE === "true",
    from: process.env.OTOVOICE_SMTP_FROM,
  };

  if (
    integration &&
    integration.connectors &&
    integration.connectors.email &&
    integration.connectors.email.encryptedCredentials &&
    decryptSecretFn
  ) {
    try {
      const decrypted = await decryptSecretFn(
        integration.connectors.email.encryptedCredentials
      );
      config = typeof decrypted === "string" ? JSON.parse(decrypted) : decrypted;
    } catch (err) {
      // fall back to env config
    }
  }

  config = config || envConfig;

  const host = config.host;
  const user = config.user;
  const pass = config.pass;

  if (!host || !user || !pass) {
    return {
      ok: true,
      mode: "mock",
      sent: false,
      warning: "SMTP/Gmail not configured — simulated email confirmation.",
      to,
      subject,
    };
  }

  const transporter = (transportFactory || nodemailer.createTransport)({
    host,
    port: config.port || 587,
    secure: config.secure === true,
    auth: { user, pass },
  });

  const info = await transporter.sendMail({
    from: config.from || user,
    to,
    subject,
    text: body,
    html: body,
  });

  return {
    ok: true,
    mode: "live",
    sent: true,
    messageId: info.messageId,
    to,
    subject,
  };
}
