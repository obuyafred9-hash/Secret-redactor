interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>
  }
  paystack_test_secret_key?: string
  paystack_secret_key?: string
  VITE_PAYSTACK_PUBLIC_KEY?: string
  NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY?: string
  PAYSTACK_PUBLIC_KEY?: string
}

interface PaystackVerification {
  status?: boolean
  message?: string
  data?: {
    status?: string
    reference?: string
    currency?: string
    amount?: number | string
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}

function getPaystackMode(secret: string): 'test' | 'live' | 'unknown' {
  if (secret.startsWith('sk_test_')) return 'test'
  if (secret.startsWith('sk_live_')) return 'live'
  return 'unknown'
}

function getPublicKeyMode(publicKey: string): 'test' | 'live' | 'unknown' {
  if (publicKey.startsWith('pk_test_')) return 'test'
  if (publicKey.startsWith('pk_live_')) return 'live'
  return 'unknown'
}

function mismatchMessage(frontendMode: 'test' | 'live', backendMode: 'test' | 'live'): string {
  return `Mode mismatch: frontend is ${frontendMode} but backend is ${backendMode}`
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === '/api/config') {
      if (request.method !== 'GET') {
        return json({ error: 'Method not allowed.' }, 405)
      }
      return json({
        publicKey:
          env.VITE_PAYSTACK_PUBLIC_KEY ||
          env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY ||
          env.PAYSTACK_PUBLIC_KEY ||
          '',
      })
    }

    if (url.pathname === '/api/verify-paystack') {
      let reference = ''
      let frontendPublicKey = ''

      if (request.method === 'GET') {
        reference = url.searchParams.get('reference')?.trim() || ''
      } else if (request.method === 'POST') {
        try {
          const body = await request.json() as { reference?: unknown; publicKey?: unknown }
          reference = typeof body.reference === 'string' ? body.reference.trim() : ''
          frontendPublicKey = typeof body.publicKey === 'string' ? body.publicKey.trim() : ''
        } catch {
          return json({
            verified: false,
            error: 'Invalid verification request.',
          }, 400)
        }
      } else {
        return json({
          verified: false,
          error: 'Invalid verification request.',
        }, 400)
      }

      if (!reference.startsWith('REDACT_')) {
        return json({
          verified: false,
          error: 'Invalid Paystack transaction reference.',
        }, 400)
      }

      const publicKey =
        env.VITE_PAYSTACK_PUBLIC_KEY ||
        env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY ||
        env.PAYSTACK_PUBLIC_KEY ||
        frontendPublicKey ||
        ''
      const frontendMode = getPublicKeyMode(publicKey)
      if (frontendMode === 'unknown') {
        return json({
          verified: false,
          error: 'VITE_PAYSTACK_PUBLIC_KEY must start with pk_test_ or pk_live_.',
        }, 400)
      }

      const secret =
        frontendMode === 'test'
          ? env.paystack_test_secret_key
          : env.paystack_secret_key
      if (!secret) {
        console.error(`Paystack verification failed: ${frontendMode === 'test' ? 'paystack_test_secret_key' : 'paystack_secret_key'} is not configured`)
        return json({
          verified: false,
          error: `${frontendMode === 'test' ? 'Test' : 'Live'} Paystack secret key is not configured.`,
        }, 500)
      }

      const mode = getPaystackMode(secret)
      if (mode === 'unknown') {
        return json({
          verified: false,
          error: 'The configured Paystack secret key has an invalid mode.',
        }, 500)
      }
      if (mode !== frontendMode) {
        const message = mismatchMessage(frontendMode, mode)
        console.error(message)
        return json({ verified: false, error: message, paystackMessage: message }, 400)
      }
      console.log(`Paystack server mode: ${mode}`)

      const response = await fetch(
        `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
        {
          headers: {
            Authorization: `Bearer ${secret}`,
          },
        },
      )

      if (!response.ok) {
        let paystackMessage = 'Paystack verification failed.'
        try {
          const errorBody = await response.json() as { message?: string }
          if (typeof errorBody.message === 'string' && errorBody.message.trim()) {
            paystackMessage = errorBody.message.trim()
          }
        } catch {
          // Preserve a fallback when Paystack returns non-JSON.
        }
        console.error(`Paystack verification error (${response.status}, ${mode} mode): ${paystackMessage}`)
        return json({
          verified: false,
          error: 'Paystack verification failed.',
          paystackMessage,
        }, response.status === 404 ? 404 : 502)
      }

      const result = await response.json() as PaystackVerification
      const tx = result.data
      const amount = Number(tx?.amount)
      const currency = tx?.currency?.toUpperCase()
      console.log("VERIFY:", amount, currency, tx?.status)
      if (result.status === false) {
        const paystackMessage = (result as { message?: string }).message || 'Transaction verification failed.'
        console.error(`Paystack verification error (200 response, ${mode} mode): ${paystackMessage}`)
        return json({
          verified: false,
          error: paystackMessage,
          paystackMessage,
        }, 402)
      }
      const isValid = (currency === "USD" && amount >= 900 && tx?.status === "success") ||
                      (currency === "KES" && amount >= 117200 && tx?.status === "success")
      const verified =
        result.status === true &&
        tx?.status === 'success' &&
        typeof tx.reference === 'string' &&
        tx.reference.startsWith('REDACT_') &&
        isValid

      if (!verified) {
        return json({
          verified: false,
          error: 'Payment is not eligible for Pro unlock.',
        }, 400)
      }

      return json({
        verified: true,
        reference: tx.reference,
        amount,
        currency,
        status: tx.status,
      })
    }

    return env.ASSETS.fetch(request)
  },
}
