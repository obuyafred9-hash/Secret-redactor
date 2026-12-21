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

interface CheckoutPayload {
  status?: string
  customer_id?: string
  customerId?: string
  organization_id?: string
  product?: { organization_id?: string } | null
  detail?: string
  error?: string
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

function upstreamError(response: Response, payload: unknown, action: string) {
  const body = payload as { detail?: string; error?: string; message?: string } | null
  const upstreamMessage = body?.detail || body?.error || body?.message
  if (response.status === 401) {
    return `Polar ${action} returned HTTP 401: ${
      upstreamMessage || 'missing or invalid POLAR_ACCESS_TOKEN'
    }`
  }
  if (response.status === 403) {
    return `Polar ${action} returned HTTP 403: ${
      upstreamMessage || 'missing token scopes'
    }. The token needs checkouts:read and license_keys:read scopes`
  }
  return upstreamMessage
    ? `Polar ${action} returned HTTP ${response.status}: ${upstreamMessage}`
    : `Polar ${action} returned HTTP ${response.status}`
}

export async function onRequestGet(context: { request: Request; env: Env }) {
  const { request, env } = context
  const checkoutId = new URL(request.url).searchParams.get('checkout_id')

  if (!checkoutId) {
    return json({ ok: false, error: 'checkout_id is required' }, 400)
  }
  if (!env.POLAR_ACCESS_TOKEN) {
    return json({ ok: false, error: 'POLAR_ACCESS_TOKEN is not configured.' }, 500)
  }

  try {
    const checkoutResponse = await polarFetch(`/v1/checkouts/${encodeURIComponent(checkoutId)}`, env.POLAR_ACCESS_TOKEN)
    const checkoutPayload = await checkoutResponse.json().catch(() => null) as CheckoutPayload | null

    if (!checkoutResponse.ok) {
      return json(
        { ok: false, error: upstreamError(checkoutResponse, checkoutPayload, 'checkout lookup') },
        checkoutResponse.status,
      )
    }

    if (!checkoutPayload || !['succeeded', 'confirmed'].includes(checkoutPayload.status || '')) {
      return json({ ok: false, error: 'Checkout payment has not succeeded' }, 402)
    }

    const customerId = checkoutPayload.customer_id || checkoutPayload.customerId
    if (!customerId) {
      return json({ ok: false, error: 'Checkout did not include a customer ID' }, 404)
    }

    let organizationId =
      env.POLAR_ORGANIZATION_ID ||
      checkoutPayload.product?.organization_id ||
      checkoutPayload.organization_id

    if (!organizationId) {
      const organizationsResponse = await polarFetch('/v1/organizations/?limit=1', env.POLAR_ACCESS_TOKEN)
      const organizationsPayload = await organizationsResponse.json().catch(() => null) as
        | { items?: Array<{ id?: string }>; detail?: string; error?: string }
        | null
      if (!organizationsResponse.ok) {
        return json(
          { ok: false, error: upstreamError(organizationsResponse, organizationsPayload, 'organization lookup') },
          organizationsResponse.status,
        )
      }
      organizationId = organizationsPayload?.items?.[0]?.id
    }

    if (!organizationId) {
      return json({ ok: false, error: 'Could not resolve a Polar organization ID.' }, 404)
    }

    let licenseKey: string | undefined
    for (let attempt = 0; attempt < 4; attempt++) {
      const params = new URLSearchParams({
        organization_id: organizationId,
        customer_id: customerId,
        limit: '100',
      })
      const licenseResponse = await polarFetch(`/v1/license-keys/?${params.toString()}`, env.POLAR_ACCESS_TOKEN)
      const licensePayload = await licenseResponse.json().catch(() => null) as
        | { items?: LicenseItem[]; result?: { items?: LicenseItem[] }; detail?: string; error?: string }
        | null

      if (!licenseResponse.ok) {
        return json(
          { ok: false, error: upstreamError(licenseResponse, licensePayload, 'license key lookup') },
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
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 1000))
    }

    if (!licenseKey) {
      return json({
        ok: false,
        valid: false,
        error: 'No license key was found for this purchase. Polar returned an empty license_keys array.',
      }, 404)
    }

    return json({ ok: true, valid: true, licenseKey })
  } catch (error) {
    console.error('Polar checkout verification failed:', error)
    const detail = error instanceof Error ? error.message : String(error)
    return json(
      { ok: false, valid: false, error: `Checkout could not be verified: ${detail}` },
      502,
    )
  }
}
