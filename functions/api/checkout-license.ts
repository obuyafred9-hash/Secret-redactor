interface Env {
  POLAR_ACCESS_TOKEN?: string
  POLAR_PRODUCT_ID?: string
  POLAR_ORGANIZATION_ID?: string
}

interface LicenseItem {
  key?: string
  customer_id?: string
  customerId?: string
  customer?: { id?: string } | null
  benefit_id?: string
  benefitId?: string
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })

async function polarFetch(path: string, token: string, init: RequestInit = {}) {
  return fetch(`https://api.polar.sh${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      ...(init.headers || {}),
    },
  })
}

export async function onRequestGet(context: { request: Request; env: Env }) {
  const { request, env } = context
  const checkoutId = new URL(request.url).searchParams.get('checkout_id')

  if (!checkoutId) {
    return json({ error: 'checkout_id is required' }, 400)
  }
  if (!env.POLAR_ACCESS_TOKEN) {
    return json({ error: 'Polar checkout verification is not configured.' }, 500)
  }
  if (!env.POLAR_ORGANIZATION_ID) {
    return json({ error: 'POLAR_ORGANIZATION_ID is not configured.' }, 500)
  }

  try {
    const checkoutResponse = await polarFetch(`/v1/checkouts/${encodeURIComponent(checkoutId)}`, env.POLAR_ACCESS_TOKEN)
    const checkoutPayload = await checkoutResponse.json().catch(() => null) as
      | {
          status?: string
          customer_id?: string
          customerId?: string
          detail?: string
          error?: string
        }
      | null

    if (!checkoutResponse.ok) {
      return json(
        { error: checkoutPayload?.detail || checkoutPayload?.error || 'Checkout could not be verified' },
        checkoutResponse.status,
      )
    }

    if (!checkoutPayload || !['succeeded', 'confirmed'].includes(checkoutPayload.status || '')) {
      return json({ error: 'Checkout payment has not succeeded' }, 402)
    }

    const customerId = checkoutPayload.customer_id || checkoutPayload.customerId
    if (!customerId) {
      return json({ error: 'Checkout did not include a customer ID' }, 404)
    }

    let licenseKey: string | undefined
    for (let attempt = 0; attempt < 3; attempt++) {
      const params = new URLSearchParams({
        organization_id: env.POLAR_ORGANIZATION_ID,
        customer_id: customerId,
        limit: '100',
      })
      const licenseResponse = await polarFetch(`/v1/license-keys/?${params.toString()}`, env.POLAR_ACCESS_TOKEN)
      const licensePayload = await licenseResponse.json().catch(() => null) as
        | { items?: LicenseItem[]; result?: { items?: LicenseItem[] }; detail?: string; error?: string }
        | null

      if (!licenseResponse.ok) {
        return json(
          { error: licensePayload?.detail || licensePayload?.error || 'License grant could not be retrieved' },
          licenseResponse.status,
        )
      }

      const items = Array.isArray(licensePayload?.items)
        ? licensePayload.items
        : licensePayload?.result?.items || []
      const grantedKey = items.find((item) =>
        item.customer_id === customerId ||
        item.customerId === customerId ||
        item.customer?.id === customerId,
      ) || items.find((item) => item.benefit_id === env.POLAR_PRODUCT_ID || item.benefitId === env.POLAR_PRODUCT_ID)

      licenseKey = grantedKey?.key
      if (licenseKey) break
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1000))
    }

    if (!licenseKey) {
      return json({ valid: false, error: 'No license key was found for this purchase yet. Please try again shortly.' }, 404)
    }

    return json({ valid: true, licenseKey })
  } catch (error) {
    console.error('Polar checkout verification failed:', error)
    return json({ valid: false, error: 'Checkout could not be verified' }, 400)
  }
}
