export function createMailer(key: string, sender: string) {
  return {
    available: Boolean(key && sender),
    async send(email: string, subject: string, text: string) {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: sender, to: [email], subject, text }),
        signal: AbortSignal.timeout(8000),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error('BloomCare email delivery failed');
    },
  };
}
