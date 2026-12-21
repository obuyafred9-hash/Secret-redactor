export interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>
  }
  POLAR_ACCESS_TOKEN: string
  POLAR_PRODUCT_ID: string
  POLAR_ORGANIZATION_ID: string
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
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  })
}

async function polarError(response: Response, payload: unknown, action: string) {
  const body = payload as { detail?: string; error?: string; message?: string } | null
  let message = body?.detail || body?.error || body?.message || ''
  if (response.status === 401) {
    message = message
      ? `Polar ${action} returned HTTP 401: ${message}`
      : `Polar ${action} returned HTTP 401: missing or invalid POLAR_ACCESS_TOKEN`
  } else if (response.status === 403) {
    message = message
      ? `Polar ${action} returned HTTP 403: ${message}. The token needs checkouts:read and license_keys:read scopes`
      : `Polar ${action} returned HTTP 403. The token needs checkouts:read and license_keys:read scopes`
  } else if (message) {
    message = `Polar ${action} returned HTTP ${response.status}: ${message}`
  } else {
    message = `Polar ${action} returned HTTP ${response.status}`
  }
  return message
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (request.method === 'GET' && url.pathname === '/api/config') {
      return json({
        checkoutConfigured: Boolean(env.POLAR_ACCESS_TOKEN && env.POLAR_PRODUCT_ID),
        licenseConfigured: Boolean(env.POLAR_ACCESS_TOKEN),
        requiredEnvironmentVariables: [
          'POLAR_ACCESS_TOKEN',
          'POLAR_PRODUCT_ID',
        ],
      })
    }

    if (
      request.method === 'POST' &&
      (url.pathname === '/api/checkout' || url.pathname === '/api/create-checkout')
    ) {
      if (!env.POLAR_ACCESS_TOKEN) {
        return json({ error: 'Polar checkout is not configured.' }, 500)
      }
      if (!env.POLAR_PRODUCT_ID) {
        return json({ error: 'The Secret Redactor product is not configured.' }, 500)
      }

      try {
        const response = await polarFetch('/v1/checkouts/', env.POLAR_ACCESS_TOKEN, {
          method: 'POST',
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
          const message = await polarError(response, payload, 'checkout API')
          return json({ ok: false, error: message }, response.status)
        }
        const checkoutUrl = payload?.url || payload?.checkout_url
        if (!checkoutUrl) {
          return json({ ok: false, error: 'Polar did not return a checkout URL.' }, 502)
        }
        return json({ url: checkoutUrl, checkoutUrl })
      } catch (error) {
        console.error('Polar checkout creation failed:', error)
        return json({ ok: false, error: 'Unable to start checkout. Please try again.' }, 502)
      }
    }

    if (url.pathname === '/api/checkout-license' && request.method === 'GET') {
      const checkoutId = url.searchParams.get('checkout_id')
      if (!checkoutId) return json({ ok: false, error: 'checkout_id is required' }, 400)
      if (!env.POLAR_ACCESS_TOKEN) {
        return json({ ok: false, error: 'POLAR_ACCESS_TOKEN is not configured.' }, 500)
      }

      try {
        const checkoutResponse = await polarFetch(
          `/v1/checkouts/${encodeURIComponent(checkoutId)}`,
          env.POLAR_ACCESS_TOKEN,
        )
        const checkout = await checkoutResponse.json().catch(() => null) as
          | {
              status?: string
              customer_id?: string
              customerId?: string
              organization_id?: string
              product?: { organization_id?: string } | null
              detail?: string
              error?: string
            }
          | null
        if (!checkoutResponse.ok) {
          const message = await polarError(checkoutResponse, checkout, 'checkout lookup')
          return json({ ok: false, error: message }, checkoutResponse.status)
        }
        if (!checkout || !['succeeded', 'confirmed'].includes(checkout.status || '')) {
          return json({ ok: false, error: 'Checkout payment has not succeeded' }, 402)
        }

        const customerId = checkout.customer_id || checkout.customerId
        if (!customerId) {
          return json({ ok: false, error: 'Checkout did not include a customer ID' }, 404)
        }

        let organizationId =
          env.POLAR_ORGANIZATION_ID ||
          checkout.product?.organization_id ||
          checkout.organization_id

        if (!organizationId) {
          const organizationsResponse = await polarFetch(
            '/v1/organizations/?limit=1',
            env.POLAR_ACCESS_TOKEN,
          )
          const organizationsPayload = await organizationsResponse.json().catch(() => null) as
            | { items?: Array<{ id?: string }>; detail?: string; error?: string }
            | null
          if (!organizationsResponse.ok) {
            const message = await polarError(
              organizationsResponse,
              organizationsPayload,
              'organization lookup',
            )
            return json({ ok: false, error: message }, organizationsResponse.status)
          }
          organizationId = organizationsPayload?.items?.[0]?.id
        }

        if (!organizationId) {
          return json({ ok: false, error: 'Could not resolve a Polar organization ID.' }, 404)
        }

        for (let attempt = 0; attempt < 4; attempt++) {
          const params = new URLSearchParams({
            organization_id: organizationId,
            customer_id: customerId,
            limit: '100',
          })
          const licenseResponse = await polarFetch(
            `/v1/license-keys/?${params.toString()}`,
            env.POLAR_ACCESS_TOKEN,
          )
          const licensePayload = await licenseResponse.json().catch(() => null) as
            | {
                items?: Array<{
                  key?: string
                  customer_id?: string
                  customerId?: string
                  customer?: { id?: string }
                  benefit_id?: string
                  benefitId?: string
                }>
                result?: {
                  items?: Array<{
                    key?: string
                    customer_id?: string
                    customerId?: string
                    customer?: { id?: string }
                    benefit_id?: string
                    benefitId?: string
                  }>
                }
                detail?: string
                error?: string
              }
            | null
          if (!licenseResponse.ok) {
            const message = await polarError(licenseResponse, licensePayload, 'license key lookup')
            return json({ ok: false, error: message }, licenseResponse.status)
          }

          const items = Array.isArray(licensePayload?.items)
            ? licensePayload.items
            : licensePayload?.result?.items || []
          const grantedKey = items.find((item) =>
            item.customer_id === customerId ||
            item.customerId === customerId ||
            item.customer?.id === customerId,
          ) || items.find((item) =>
            item.benefit_id === env.POLAR_PRODUCT_ID ||
            item.benefitId === env.POLAR_PRODUCT_ID,
          )
          if (grantedKey?.key) {
            return json({ ok: true, valid: true, licenseKey: grantedKey.key })
          }
          if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 1000))
        }

        return json({
          ok: false,
          error: 'No license key was found for this purchase. Polar returned an empty license_keys array.',
        }, 404)
      } catch (error) {
        console.error('Polar checkout verification failed:', error)
        const detail = error instanceof Error ? error.message : String(error)
        return json(
          { ok: false, error: `Checkout could not be verified: ${detail}` },
          502,
        )
      }
    }

    if (url.pathname === '/api/verify-license' && request.method === 'POST') {
      try {
        const body = await request.json() as { licenseKey?: string }
        const licenseKey = body.licenseKey?.trim()
        if (!licenseKey) return json({ ok: false, valid: false, error: 'licenseKey is required' }, 400)
        if (!licenseKey.startsWith('SRPRO--')) {
          return json({ ok: false, valid: false, error: 'Enter a valid Secret Redactor Pro license key beginning with SRPRO--.' }, 400)
        }

        let organizationId: string | undefined = env.POLAR_ORGANIZATION_ID?.trim() || undefined
        if (!organizationId) {
          if (!env.POLAR_ACCESS_TOKEN) {
            return json({ ok: false, valid: false, error: 'License verification is not configured.' }, 500)
          }

          if (env.POLAR_PRODUCT_ID) {
            const productResponse = await polarFetch(
              `/v1/products/${encodeURIComponent(env.POLAR_PRODUCT_ID)}`,
              env.POLAR_ACCESS_TOKEN,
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
            const checkoutResponse = await polarFetch(
              `/v1/checkouts/?${params.toString()}`,
              env.POLAR_ACCESS_TOKEN,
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

        const activateResponse = await fetch('https://api.polar.sh/v1/customer-portal/license-keys/activate', {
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
        })
        const activatePayload = await activateResponse.json().catch(() => null) as
          | {
              status?: string
              detail?: unknown
              error?: unknown
              message?: unknown
              license_key?: { status?: string }
            }
          | null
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

        const detail = activatePayload?.detail
        let message = ''
        if (typeof detail === 'string') {
          message = detail
        } else if (Array.isArray(detail)) {
          message = detail
            .map((item) => typeof item === 'string'
              ? item
              : item && typeof item === 'object' && 'msg' in item && typeof item.msg === 'string'
                ? item.msg
                : '')
            .filter(Boolean)
            .join('; ')
        }
        if (!message && typeof activatePayload?.error === 'string') message = activatePayload.error
        if (!message && activatePayload?.error && typeof activatePayload.error === 'object'
          && 'message' in activatePayload.error && typeof activatePayload.error.message === 'string') {
          message = activatePayload.error.message
        }
        if (!message && typeof activatePayload?.message === 'string') message = activatePayload.message
        if (!message) message = 'License key is invalid or inactive'
        return json({ ok: false, valid: false, error: message }, activateResponse.ok ? 400 : activateResponse.status)
      } catch (error) {
        console.error('Polar license verification failed:', error)
        return json({ ok: false, valid: false, error: 'License key could not be verified' }, 400)
      }
    }

    return env.ASSETS.fetch(request)
  },
}
