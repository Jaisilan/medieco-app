import { PDFDocument, StandardFonts, rgb } from 'npm:pdf-lib@1.17.1';

export const receiptSupport = { email: 'bloomcare.cs@gmail.com', phone: '0124005875' };
const malaysiaDate = new Intl.DateTimeFormat('en-MY', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kuala_Lumpur',
});

export function receiptPaymentDate(paidAt: string) {
  return malaysiaDate.format(new Date(paidAt));
}

export async function createReceiptPdf(receipt: {
  reference: string;
  plan: string;
  amountSen: number;
  quantity: number;
  paidDate: string;
  planId?: string;
}) {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`BloomCare Payment Receipt ${receipt.reference}`);
  pdf.setAuthor('BloomCare by Luxuriant Solutions');
  pdf.setLanguage('ms-MY');
  const page = pdf.addPage([595.28, 841.89]);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const navy = rgb(0.08, 0.17, 0.29);
  const rose = rgb(0.59, 0.20, 0.27);
  const pale = rgb(0.98, 0.94, 0.94);
  const muted = rgb(0.3, 0.34, 0.4);
  const margin = 48;
  const right = 547;
  const quantityColumn = 335;
  const unitPriceColumn = 430;
  const money = (sen: number) => `RM ${(sen / 100).toFixed(2)}`;

  function text(value: string, x: number, y: number, size: number, strong = false, color = navy) {
    page.drawText(value, { x, y, size, font: strong ? bold : regular, color });
  }
  function rightText(value: string, x: number, y: number, size: number, strong = false) {
    const font = strong ? bold : regular;
    text(value, x - font.widthOfTextAtSize(value, size), y, size, strong);
  }
  function rule(y: number) {
    page.drawLine({ start: { x: margin, y }, end: { x: right, y }, thickness: 0.7, color: rgb(0.87, 0.86, 0.86) });
  }

  page.drawRectangle({ x: 0, y: 834, width: 595.28, height: 8, color: rose });
  text('bloomcare', margin, 770, 29, true, rose);
  text('BloomCare by Luxuriant Solutions', margin, 749, 11);
  rightText('RESIT BAYARAN', right, 779, 11, true);
  rightText('PAYMENT RECEIPT', right, 761, 10);
  rule(727);

  text('No. tempahan dan resit / Order and receipt no.', margin, 696, 10, false, muted);
  text(receipt.reference, margin, 667, 23, true);
  text('Tarikh bayaran / Payment date (MYT)', margin, 631, 10, false, muted);
  text(receipt.paidDate.replace(/[\u00a0\u202f]/g, ' '), margin, 613, 12);

  page.drawRectangle({ x: margin, y: 556, width: right - margin, height: 28, color: pale });
  text('Pakej / Plan', margin + 12, 566, 10, true);
  rightText('Kuantiti / Qty', quantityColumn, 566, 10, true);
  rightText('Harga / Unit price', unitPriceColumn, 566, 10, true);
  rightText('Amaun / Amount', right - 12, 566, 10, true);
  text(receipt.plan, margin + 12, 531, 12, true);
  const coverage = receipt.planId === 'self-split' ? 'Bulan 1–6 / Months 1–6'
    : receipt.planId === 'self-renewal' ? 'Bulan 7–12 / Months 7–12'
      : 'Bekalan 12 bulan / 12-month subscription';
  text(coverage, margin + 12, 513, 10, false, muted);
  rightText(String(receipt.quantity), quantityColumn, 531, 11);
  rightText(money(receipt.amountSen / receipt.quantity), unitPriceColumn, 531, 11);
  rightText(money(receipt.amountSen), right - 12, 531, 11, true);
  rule(490);

  text('Jumlah dibayar / Total paid', margin + 12, 460, 14, true);
  rightText(money(receipt.amountSen), right - 12, 460, 19, true);
  text(receipt.planId === 'self-split' ? 'Bayaran pertama diterima / Initial payment received'
    : receipt.planId === 'self-renewal' ? 'Pembaharuan diterima / Renewal paid'
      : 'Bayaran penuh diterima / Paid in full', margin + 12, 439, 10, true, rose);

  rule(151);
  text('Khidmat pelanggan / Customer support', margin, 127, 10, true);
  text(`${receiptSupport.email}  |  ${receiptSupport.phone}`, margin, 108, 10);
  text('medieco.my/bloomcare', margin, 91, 10, false, muted);

  return {
    filename: `BloomCare-Receipt-${receipt.reference}.pdf`,
    bytes: await pdf.save(),
  };
}
