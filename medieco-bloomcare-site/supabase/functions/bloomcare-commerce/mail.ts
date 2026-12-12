import nodemailer from 'npm:nodemailer@10.6.3';

type MailOptions = { replyTo: string; messageId: string };

export type Mailer = {
  available: boolean;
  send(email: string, subject: string, text: string, options?: MailOptions): Promise<void>;
};

const address = 'noreply@medieco.my';
const host = 'smtp.hostinger.com';
const singleAddress = /^[^\s@<>,;():"\\\[\]]+@[^\s@<>,;():"\\\[\]]+\.[^\s@<>,;():"\\\[\]]+$/;

export function createMailer({ smtpPassword, resendKey, resendSender }: {
  smtpPassword: string;
  resendKey: string;
  resendSender: string;
}): Mailer {
  if (smtpPassword) {
    const transport = nodemailer.createTransport({
      host,
      port: 465,
      secure: true,
      auth: { user: address, pass: smtpPassword },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 12000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });

    return {
      available: true,
      async send(email, subject, text, options) {
        if (!singleAddress.test(email)) throw new Error('Invalid recipient address');
        const delivery = await transport.sendMail({
          from: { name: 'BloomCare', address },
          to: { name: '', address: email },
          subject,
          text,
          ...options,
        });
        if (!delivery.accepted.length) throw new Error('BloomCare email delivery failed');
      },
    };
  }

  return {
    available: Boolean(resendKey && resendSender),
    async send(email, subject, text, options) {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json',
          ...(options && { 'Idempotency-Key': options.messageId }),
        },
        body: JSON.stringify({ from: resendSender, to: [email], subject, text, reply_to: options?.replyTo }),
        signal: AbortSignal.timeout(8000),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error('BloomCare email delivery failed');
    },
  };
}
