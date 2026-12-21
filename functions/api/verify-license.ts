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

  let body: { licenseKey?: string }
  try {
    body = await context.request.json() as { licenseKey?: string }
  } catch {
    return json({ valid: false, error: 'Invalid JSON request body' }, 400)
  }

  const licenseKey = body.licenseKey?.trim()
  if (!licenseKey) {
    return json({ valid: false, error: 'licenseKey is required' }, 400)
  }
  if (!licenseKey.startsWith('SRPRO--')) {
    return json({ valid: false, error: 'Enter a valid Secret Redactor Pro license key beginning with SRPRO--.' }, 400)
  }

  try {
    let organizationId = env.POLAR_ORGANIZATION_ID?.trim()
    if (!organizationId) {
      if (!env.POLAR_ACCESS_TOKEN) {
        return json({ ok: false, valid: false, error: 'License verification is not configured.' }, 500)
      }

      if (env.POLAR_PRODUCT_ID) {
        const productResponse = await fetch(
          `https://api.polar.sh/v1/products/${encodeURIComponent(env.POLAR_PRODUCT_ID)}`,
          {
            headers: {
              Authorization: `Bearer ${env.POLAR_ACCESS_TOKEN}`,
              Accept: 'application/json',
            },
          },
        )
        const productPayload = await productResponse.json().catch(() => null) as
          | {
              organization_id?: string
              organization?: { id?: string }
              detail?: string
              error?: string
            }
          | null
        if (productResponse.ok) {
          organizationId =
            productPayload?.organization_id?.trim() ||
            productPayload?.organization?.id?.trim()
        }
      }

      if (!organizationId && env.POLAR_PRODUCT_ID) {
        const params = new URLSearchParams({
          product_id: env.POLAR_PRODUCT_ID,
          limit: '1',
        })
        const checkoutResponse = await fetch(
          `https://api.polar.sh/v1/checkouts/?${params.toString()}`,
          {
            headers: {
              Authorization: `Bearer ${env.POLAR_ACCESS_TOKEN}`,
              Accept: 'application/json',
            },
          },
        )
        const checkoutPayload = await checkoutResponse.json().catch(() => null) as
          | {
              items?: Array<{
                product?: { organization_id?: string }
                organization_id?: string
              }>
              result?: {
                items?: Array<{
                  product?: { organization_id?: string }
                  organization_id?: string
                }>
              }
              detail?: string
              error?: string
            }
          | null
        if (checkoutResponse.ok) {
          const items = Array.isArray(checkoutPayload?.items)
            ? checkoutPayload.items
            : checkoutPayload?.result?.items || []
          const firstItem = items[0]
          organizationId =
            firstItem?.product?.organization_id?.trim() ||
            firstItem?.organization_id?.trim()
        }
      }
    }
    if (!organizationId) {
      return json({ ok: false, valid: false, error: 'Could not resolve a Polar organization ID.' }, 404)
    }

    const activateResponse = await fetch(
      'https://api.polar.sh/v1/customer-portal/license-keys/activate',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          key: licenseKey,
          organization_id: organizationId,
          label: 'Secret Redactor Web',
        }),
      },
    )

    const activatePayload = await activateResponse.json().catch(() => null) as {
      status?: string
      detail?: unknown
      error?: unknown
      message?: unknown
      license_key?: { status?: string }
    }

    const polarStatus = activatePayload?.license_key?.status || activatePayload?.status
    const combinedActivationMessage = [
      typeof activatePayload?.detail === 'string' ? activatePayload.detail : '',
      typeof activatePayload?.error === 'string' ? activatePayload.error : '',
      typeof activatePayload?.message === 'string' ? activatePayload.message : '',
    ].join(' ').toLowerCase()
    const alreadyActivated =
      combinedActivationMessage.includes('already activated') ||
      combinedActivationMessage.includes('already been activated')
    const activationSucceeded =
      activateResponse.ok &&
      [200, 201].includes(activateResponse.status) &&
      (polarStatus === 'granted' ||
        polarStatus === 'activated' ||
        polarStatus === 'active' ||
        Boolean(activatePayload?.license_key))
    if (activationSucceeded || alreadyActivated) {
      return json({ ok: true, valid: true })
    }

    const extractPolarMessage = (payload: typeof activatePayload): string => {
      const detail = payload?.detail
      if (typeof detail === 'string') return detail
      if (Array.isArray(detail)) {
        const messages = detail
          .map((item) => typeof item === 'string'
            ? item
            : item && typeof item === 'object' && 'msg' in item && typeof item.msg === 'string'
              ? item.msg
              : '')
          .filter(Boolean)
        if (messages.length) return messages.join('; ')
      }
      if (typeof payload?.error === 'string') return payload.error
      if (payload?.error && typeof payload.error === 'object' && 'message' in payload.error && typeof payload.error.message === 'string') {
        return payload.error.message
      }
      if (typeof payload?.message === 'string') return payload.message
      return 'License key is invalid or inactive'
    }

    const message = extractPolarMessage(activatePayload)
    return json({ ok: false, valid: false, error: message }, activateResponse.ok ? 400 : activateResponse.status)
  } catch (error) {
    console.error('Polar license verification failed:', error)
    return json({ ok: false, valid: false, error: 'License key could not be verified' }, 400)
  }
}
