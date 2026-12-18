export async function onRequestPost(context) {
  let reference = ''

  try {
    const body = await context.request.json()
    reference = typeof body.reference === 'string' ? body.reference.trim() : ''
  } catch {
    return json({ error: 'Invalid JSON body.' }, 400)
  }

  if (!reference) {
    return json({ error: 'A Paystack transaction reference is required.' }, 400)
  }

  const secret =
    context.env.PAYSTACK_SECRET_KEY ||
    context.env.paystack_secret_key ||
    context.env.paystack_test_secret_key

  if (!secret) {
    console.error(
      'Paystack verification failed: a PAYSTACK_SECRET_KEY, paystack_secret_key, or paystack_test_secret_key is not configured in the Cloudflare Pages Function environment.',
    )
    return json(
      { error: 'Secret key not configured in Cloudflare Pages Function env' },
      500,
    )
  }

  let response
  try {
    response = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        headers: {
          Authorization: `Bearer ${secret}`,
        },
      },
    )
  } catch (error) {
    console.error('Paystack verification request failed.', error)
    return json({ error: 'Paystack verification failed.' }, 502)
  }

  let result
  try {
    result = await response.json()
  } catch {
    console.error(`Paystack returned a non-JSON response (${response.status}).`)
    return json({ error: 'Paystack verification failed.' }, 502)
  }

  if (!response.ok) {
    const message =
      typeof result.message === 'string' && result.message.trim()
        ? result.message.trim()
        : 'Paystack verification failed.'
    console.error(`Paystack verification error (${response.status}): ${message}`)
    return json({ error: message }, response.status === 404 ? 404 : 502)
  }

  const transaction = result.data
  if (!transaction) {
    return json({ error: 'Transaction data is missing.' }, 400)
  }

  return json({
    amount: Number(transaction.amount),
    currency: typeof transaction.currency === 'string'
      ? transaction.currency.toUpperCase()
      : '',
    status: transaction.status,
    reference: transaction.reference,
  })
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}
