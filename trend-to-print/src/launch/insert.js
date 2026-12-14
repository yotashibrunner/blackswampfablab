// Printable insert card (3.5" x 2" business-card size, 10-up on a letter sheet or a single card):
// thank-you, care note and a QR code that takes the buyer to their Etsy purchases page to leave a review.
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

const W = 252, H = 144; // 3.5 x 2 in at 72 dpi

async function card(doc, x, y, { product, shop = 'Black Swamp Fab Lab', reviewUrl, siteUrl, clubUrl }) {
  const qr = await QRCode.toBuffer(reviewUrl, { margin: 0, width: 220, errorCorrectionLevel: 'M' });
  const qr2 = clubUrl ? await QRCode.toBuffer(clubUrl, { margin: 0, width: 220, errorCorrectionLevel: 'M' }) : null;
  doc.save().rect(x, y, W, H).lineWidth(0.3).dash(2, { space: 2 }).strokeColor('#bbbbbb').stroke().undash().restore();
  doc.fillColor('#151806').font('Helvetica-Bold').fontSize(12).text('Thank you!', x + 12, y + 12, { width: W - 100 });
  doc.font('Helvetica').fontSize(7).fillColor('#5a6b1c').text(shop.toUpperCase(), x + 12, doc.y + 1, { width: W - 100, characterSpacing: 0.6 });
  doc.font('Helvetica').fontSize(7.5).fillColor('#333')
    .text(`Your ${product} was designed and printed in Toledo, Ohio.`, x + 12, doc.y + 6, { width: W - 100 })
    .moveDown(0.4)
    .text(qr2 ? 'A quick review helps a small shop more than you would think: top code. Bottom code: first dibs on new parts.' : 'A quick review helps a small shop more than you would think. Scan the code to leave one.', { width: W - 100 })
    .moveDown(0.4)
    .text('Care: keep out of hot cars where noted; wipe clean with mild soap.', { width: W - 100 });
  if (siteUrl) doc.fontSize(7).fillColor('#5a6b1c').text(siteUrl.replace(/^https?:\/\//, ''), x + 12, y + H - 20, { width: W - 100 });
  if (qr2) {
    doc.image(qr, x + W - 74, y + 8, { width: 52 });
    doc.fontSize(5.5).fillColor('#666').text('Leave a review', x + W - 84, y + 62, { width: 72, align: 'center' });
    doc.image(qr2, x + W - 74, y + 76, { width: 52 });
    doc.fontSize(5.5).fillColor('#666').text('New parts first', x + W - 84, y + 130, { width: 72, align: 'center' });
  } else {
    doc.image(qr, x + W - 84, y + 22, { width: 72 });
    doc.fontSize(6).fillColor('#666').text('Leave a review', x + W - 84, y + 98, { width: 72, align: 'center' });
  }
}

/** sheet=true -> 10 cards on US Letter; else one card-size page. Returns a Buffer. */
export async function insertCardPdf({ product, sheet = true, reviewUrl = 'https://www.etsy.com/your/purchases', siteUrl = 'https://blackswampfablab.com', club = true }) {
  const clubUrl = club ? `${siteUrl.replace(/\/$/, '')}/club?src=card` : null;
  const doc = new PDFDocument(sheet ? { size: 'LETTER', margin: 0 } : { size: [W, H], margin: 0 });
  const chunks = []; doc.on('data', c => chunks.push(c));
  const done = new Promise(r => doc.on('end', r));
  if (sheet) {
    const ox = (612 - 2 * W) / 2, oy = (792 - 5 * H) / 2;
    for (let i = 0; i < 10; i++) await card(doc, ox + (i % 2) * W, oy + Math.floor(i / 2) * H, { product, reviewUrl, siteUrl, clubUrl });
  } else await card(doc, 0, 0, { product, reviewUrl, siteUrl, clubUrl });
  doc.end(); await done;
  return Buffer.concat(chunks);
}
