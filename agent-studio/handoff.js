const QRCode = require('qrcode');

async function createHandoff(channel, recipient, message) {
  if (!['whatsapp', 'sms', 'call'].includes(channel) ||
      typeof recipient !== 'string' || !/^\+[1-9]\d{6,14}$/.test(recipient) ||
      typeof message !== 'string' || message.length > 300) {
    throw new Error('Choose a phone app, an international number, and a draft of up to 300 characters.');
  }
  const payload = encodeURIComponent(message);
  let url;
  if (channel === 'whatsapp') url = `https://wa.me/${recipient.slice(1)}?text=${payload}`;
  else if (channel === 'sms') url = `sms:${recipient}?body=${payload}`;
  else url = `tel:${recipient}`;
  return { url, image: await QRCode.toDataURL(url, { width: 240, margin: 2 }) };
}

module.exports = { createHandoff };
