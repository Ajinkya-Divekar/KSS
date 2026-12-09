
const crypto = require('crypto');
const store = require('../lib/credit-store.js');

module.exports.config = {
  api: { bodyParser: false }
};

function normalisePhone(value) {
  return String(value || '').replace(/\D/g, '');
}

async function readRawBody(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('Payload too large');
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

function verifySignature(rawBody, signature) {
  const secret = process.env.WHATSAPP_APP_SECRET || '';

  if (!secret || !signature || !signature.startsWith('sha256=')) {
    return false;
  }

  const expected = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .digest();

  let received;
  try {
    received = Buffer.from(signature.slice(7), 'hex');
  } catch {
    return false;
  }

  return received.length === expected.length &&
    crypto.timingSafeEqual(received, expected);
}

async function redisCommand(args) {
  const url = process.env.UPSTASH_REDIS_REST_URL ||
    process.env.KV_REST_API_URL;

  const token = process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN;

  if (!url || !token) throw new Error('Redis not configured');

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(args.map(String))
  });

  const data = await response.json();

  if (!response.ok || data.error) {
    throw new Error('Redis operation failed');
  }

  return data.result;
}

async function sendWhatsApp(to, message) {
  const version = process.env.WHATSAPP_API_VERSION || 'v27.0';
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const token = process.env.WHATSAPP_ACCESS_TOKEN;

  const response = await fetch(
    `https://graph.facebook.com/${version}/${phoneId}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        ...message
      })
    }
  );

  const result = await response.json();

  if (!response.ok) {
    console.error('WhatsApp API error:', result);
    throw new Error('WhatsApp message failed');
  }

  return result;
}

async function sendMenu(to) {
  return sendWhatsApp(to, {
    type: 'interactive',
    interactive: {
      type: 'button',
      body: {
        text: 'Welcome to KSS Credit Assistant.\n\nGenerate a new customer credit application link below.'
      },
      action: {
        buttons: [
          {
            type: 'reply',
            reply: {
              id: 'generate_credit_link',
              title: 'Generate Credit Link'
            }
          }
        ]
      }
    }
  });
}

async function sendText(to, text) {
  return sendWhatsApp(to, {
    type: 'text',
    text: {
      preview_url: false,
      body: text
    }
  });
}

async function handleMessage(message) {
  const sender = normalisePhone(message.from);

  const admins = String(
    process.env.WHATSAPP_ADMIN_PHONES ||
    process.env.WHATSAPP_ADMIN_PHONE ||
    ''
  )
    .split(',')
    .map(normalisePhone)
    .filter(Boolean);

  // Only authorised KSS numbers can use the bot.
  if (!admins.includes(sender)) return;

  const text = (message.text?.body || '').trim().toLowerCase();

  const buttonId =
    message.interactive?.button_reply?.id ||
    message.button?.payload ||
    '';

  if (['credit', 'menu', 'start'].includes(text)) {
    await sendMenu(sender);
    return;
  }

  if (buttonId === 'generate_credit_link') {
    try {
      const { id, expiresAt } = await store.createLink({});

      const site = (process.env.SITE_URL ||
        'https://www.ksstissue.com').replace(/\/+$/, '');

      const url = `${site}/credit/${id}`;

      const expiry = new Date(expiresAt).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata'
      });

      await sendText(
        sender,
        `New credit application link generated.\n\n${url}\n\nExpires: ${expiry}\n\nThis invitation can be submitted only once.`
      );
    } catch (error) {
      console.error('Credit link generation failed:', error.message);
      await sendText(
        sender,
        'Unable to generate the credit link right now. Please try again.'
      );
    }

    return;
  }

  await sendText(sender, 'Send "credit" to open the KSS Credit Assistant menu.');
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  // Meta webhook verification.
  if (req.method === 'GET') {
    const query = new URL(req.url, 'https://localhost').searchParams;

    const mode = query.get('hub.mode');
    const token = query.get('hub.verify_token');
    const challenge = query.get('hub.challenge');

    if (
      mode === 'subscribe' &&
      token === process.env.WHATSAPP_VERIFY_TOKEN &&
      challenge
    ) {
      return res.status(200).send(challenge);
    }

    return res.status(403).send('Verification failed');
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let rawBody;

  try {
    rawBody = await readRawBody(req);
  } catch {
    return res.status(413).json({ error: 'Payload too large' });
  }

  if (!verifySignature(
    rawBody,
    req.headers['x-hub-signature-256']
  )) {
    return res.status(401).json({ error: 'Invalid signature' });
  }

  let payload;

  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return res.status(400).json({ error: 'Invalid JSON' });
  }

  try {
    for (const entry of payload.entry || []) {
      for (const change of entry.changes || []) {
        for (const message of change.value?.messages || []) {
          if (!message.id) continue;

          const eventKey = `whatsapp:event:${message.id}`;

          // Prevent duplicate processing of Meta webhook retries.
          const claimed = await redisCommand([
            'SET', eventKey, '1', 'NX', 'EX', '86400'
          ]);

          if (claimed !== 'OK') continue;

          try {
            await handleMessage(message);
          } catch (error) {
            await redisCommand(['DEL', eventKey]).catch(() => {});
            throw error;
          }
        }
      }
    }

    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error('WhatsApp webhook error:', error.message);
    return res.status(500).json({ error: 'Webhook processing failed' });
  }
};

