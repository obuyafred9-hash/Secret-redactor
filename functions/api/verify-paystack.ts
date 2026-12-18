interface Env {
  paystack_test_secret_key?: string
  paystack_secret_key?: string
  PAYSTACK_SECRET_KEY?: string
  VITE_PAYSTACK_PUBLIC_KEY?: string
  PAYSTACK_PUBLIC_KEY?: string
  PRO_ACTIVATION_SIGNING_KEY?: string
}

interface PaystackResponse {
  status: boolean
  message?: string
  data?: {
    status: string
    reference: string
    amount: number | string
    currency: string
    customer?: { email?: string }
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}

async function sign(value: string, secret: string) {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(value))
  return Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}

export async function onRequestPost(context: { env: Env; request: Request }) {
  let reference: string
  let frontendPublicKey = ''
  try {
    const body = await context.request.json() as { reference?: unknown; publicKey?: unknown }
    reference = typeof body.reference === 'string' ? body.reference.trim() : ''
    frontendPublicKey = typeof body.publicKey === 'string' ? body.publicKey.trim() : ''
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400)
  }
  if (!reference) return json({ error: 'A Paystack transaction reference is required.' }, 400)

  const publicKey =
    context.env.VITE_PAYSTACK_PUBLIC_KEY ||
    context.env.PAYSTACK_PUBLIC_KEY ||
    frontendPublicKey ||
    ''
  const publicMode = !publicKey
    ? 'test'
    : publicKey.startsWith('pk_test_')
      ? 'test'
      : publicKey.startsWith('pk_live_')
        ? 'live'
        : 'unknown'
  if (publicMode === 'unknown') {
    return json({
      error: 'VITE_PAYSTACK_PUBLIC_KEY must start with pk_test_ or pk_live_.',
    }, 400)
  }

  const secret =
    context.env.PAYSTACK_SECRET_KEY ||
    (publicMode === 'test'
      ? context.env.paystack_test_secret_key
      : context.env.paystack_secret_key) ||
    context.env.paystack_secret_key ||
    context.env.paystack_test_secret_key
  if (!secret) {
    console.error('Paystack verification failed: a PAYSTACK_SECRET_KEY, paystack_secret_key, or paystack_test_secret_key is not configured in the Cloudflare Pages Function environment')
    return json({
      error: 'Secret key not configured in Cloudflare Pages Function env',
    }, 500)
  }

  const mode = secret.startsWith('sk_test_') ? 'test' : secret.startsWith('sk_live_') ? 'live' : 'unknown'
  if (mode === 'unknown') {
    return json({
      verified: false,
      error: 'The configured Paystack secret key has an invalid mode.',
    }, 500)
  }
  if (mode !== publicMode) {
    const message = `Mode mismatch: frontend ${publicMode} but backend ${mode}`
    console.error(message)
    return json({ verified: false, error: message, paystackMessage: message }, 400)
  }
  console.log(`Paystack server mode: ${mode}`)

  const response = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
    { headers: { Authorization: `Bearer ${secret}` } },
  )
  if (!response.ok) {
    let paystackMessage = 'Paystack verification failed.'
    try {
      const errorBody = await response.json() as { status?: boolean; message?: string }
      console.log('Full Paystack verification response:', errorBody)
      if (typeof errorBody.message === 'string' && errorBody.message.trim()) {
        paystackMessage = errorBody.message.trim()
      }
    } catch {
      // Preserve a fallback when Paystack returns non-JSON.
    }
    console.error(`Paystack verification error (${response.status}, ${mode} mode): ${paystackMessage}`)
    return json({
      verified: false,
      error: paystackMessage,
      paystackMessage,
    }, response.status === 404 ? 404 : 502)
  }

  const result = await response.json() as PaystackResponse
  const tx = result.data
  const amount = Number(tx?.amount)
  const currency = tx?.currency?.toUpperCase()
  console.log("VERIFY:", amount, currency, tx?.status)

  if (!result.status || result.data?.status !== 'success') {
    const paystackMessage = result.message || 'Transaction was not successful.'
    console.log('Full Paystack verification response:', result)
    console.error(`Paystack verification error (200 response, ${mode} mode): ${paystackMessage}`)
    return json({
      verified: false,
      error: paystackMessage,
      paystackMessage,
    }, 402)
  }

  if (!tx) {
    return json({ error: 'Transaction data is missing.' }, 400)
  }

  const isValid = (currency === "USD" && amount >= 900 && tx.status === "success") ||
                  (currency === "KES" && amount >= 117200 && tx.status === "success")

  if (!isValid) {
    return json({
      verified: false,
      error: 'Payment is not eligible for Pro unlock.',
    }, 400)
  }

  const signingSecret = context.env.PRO_ACTIVATION_SIGNING_KEY || secret
  const payload = JSON.stringify({
    verified: true,
    reference: tx.reference,
    email: tx.customer?.email || null,
    amount: tx.amount,
    currency: tx.currency,
  })
  const signature = await sign(payload, signingSecret)
  const payloadHex = Array.from(new TextEncoder().encode(payload), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  return json({
    verified: true,
    reference: tx.reference,
    token: `${payloadHex}.${signature}`,
    amount,
    currency,
    status: tx.status,
  })
}
