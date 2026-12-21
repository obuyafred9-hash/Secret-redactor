interface Env {
  POLAR_ACCESS_TOKEN?: string
  POLAR_PRODUCT_ID?: string
  POLAR_ORGANIZATION_ID?: string
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })

export async function onRequestPost(context: { request: Request; env: Env }) {
  const { env } = context

  if (!env.POLAR_ACCESS_TOKEN) {
    return json({ error: 'Polar checkout is not configured.' }, 500)
  }
  if (!env.POLAR_PRODUCT_ID) {
    return json({ error: 'The Secret Redactor product is not configured.' }, 500)
  }

  try {
    const url = new URL(context.request.url)
    const response = await fetch('https://api.polar.sh/v1/checkouts/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.POLAR_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        products: [env.POLAR_PRODUCT_ID],
        success_url: `${url.origin}/?checkout_id={CHECKOUT_ID}`,
        allow_discount_codes: true,
      }),
    })

    const payload = await response.json().catch(() => null) as
      | { url?: string; checkout_url?: string; detail?: string; error?: string }
      | null

    if (!response.ok) {
      return json(
        { error: payload?.detail || payload?.error || 'Unable to start checkout. Please try again.' },
        response.status,
      )
    }

    const checkoutUrl = payload?.url || payload?.checkout_url
    if (!checkoutUrl) {
      return json({ error: 'Polar did not return a checkout URL.' }, 502)
    }

    return json({ url: checkoutUrl, checkoutUrl })
  } catch (error) {
    console.error('Polar checkout creation failed:', error)
    return json({ error: 'Unable to start checkout. Please try again.' }, 502)
  }
}
