interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>
  }
  PAYSTACK_SECRET_KEY: string
  VITE_PAYSTACK_PUBLIC_KEY?: string
  NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY?: string
  PAYSTACK_PUBLIC_KEY?: string
}

interface PaystackVerification {
  status?: boolean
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

      if (request.method === 'GET') {
        reference = url.searchParams.get('reference')?.trim() || ''
      } else if (request.method === 'POST') {
        try {
          const body = await request.json() as { reference?: unknown }
          reference = typeof body.reference === 'string' ? body.reference.trim() : ''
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

      const response = await fetch(
        `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
        {
          headers: {
            Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`,
          },
        },
      )

      if (!response.ok) {
        return json({
          verified: false,
          error: 'Paystack verification failed.',
        }, 400)
      }

      const result = await response.json() as PaystackVerification
      const tx = result.data
      const amount = Number(tx?.amount)
      const currency = tx?.currency?.toUpperCase()
      console.log("VERIFY:", amount, currency, tx?.status)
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
