import { Polar } from '@polar-sh/sdk'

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
    headers: { 'Content-Type': 'application/json' },
  })

async function activateLicenseKey(key: string, organizationId: string) {
  const response = await fetch(
    'https://api.polar.sh/v1/customer-portal/license-keys/activate',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        key,
        organization_id: organizationId,
        label: 'Web Browser',
      }),
    },
  )
  if (!response.ok) {
    throw new Error('License key could not be activated')
  }
  return response.json()
}

async function collectLicenseKeys(iterator: unknown): Promise<any[]> {
  const keys: any[] = []
  if (!iterator || typeof (iterator as any)[Symbol.asyncIterator] !== 'function') {
    const direct = iterator as any
    const items = direct?.result?.items || direct?.items || []
    return Array.isArray(items) ? items : []
  }

  for await (const page of iterator as AsyncIterable<any>) {
    const items = page?.result?.items || page?.items || []
    if (Array.isArray(items)) keys.push(...items)
  }
  return keys
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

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
        const polar = new Polar({
          accessToken: env.POLAR_ACCESS_TOKEN,
          server: 'production',
        })
        const checkout = await polar.checkouts.create({
          products: [env.POLAR_PRODUCT_ID],
          successUrl: `${url.origin}/?checkout_id={CHECKOUT_ID}`,
        })
        const checkoutUrl =
          (checkout as { url?: string }).url ||
          (checkout as { checkoutUrl?: string }).checkoutUrl
        if (!checkoutUrl) {
          return json({ error: 'Polar did not return a checkout URL.' }, 502)
        }
        return json({ url: checkoutUrl, checkoutUrl })
      } catch (error) {
        console.error('Polar checkout creation failed:', error)
        return json({ error: 'Unable to start checkout. Please try again.' }, 502)
      }
    }

    if (url.pathname === '/api/checkout-license' && request.method === 'GET') {
      const checkoutId = url.searchParams.get('checkout_id')
      if (!checkoutId) return json({ error: 'checkout_id is required' }, 400)

      try {
        const polar = new Polar({
          accessToken: env.POLAR_ACCESS_TOKEN,
          server: 'production',
        })
        const checkout = await polar.checkouts.get({ id: checkoutId })
        if (checkout.status !== 'succeeded') {
          return json({ error: 'Checkout payment has not succeeded' }, 402)
        }

        const listed = await polar.licenseKeys.list({
          organizationId: env.POLAR_ORGANIZATION_ID,
          benefitId: env.POLAR_PRODUCT_ID,
          limit: 100,
        })
        const licenseKeys = await collectLicenseKeys(listed)
        const grantedKey = licenseKeys.find((item) =>
          item?.customerId === checkout.customerId ||
          item?.customer?.id === checkout.customerId ||
          item?.benefitId === env.POLAR_PRODUCT_ID,
        )
        const key = grantedKey?.key
        if (!key) return json({ error: 'No license key was found for this purchase' }, 404)

        await activateLicenseKey(key, env.POLAR_ORGANIZATION_ID)
        return json({ valid: true, licenseKey: key })
      } catch (error) {
        console.error('Polar checkout verification failed:', error)
        return json({ error: 'Checkout could not be verified' }, 400)
      }
    }

    if (url.pathname === '/api/verify-license' && request.method === 'POST') {
      try {
        const body = await request.json() as { licenseKey?: string }
        const licenseKey = body.licenseKey?.trim()
        if (!licenseKey) return json({ error: 'licenseKey is required' }, 400)

        await activateLicenseKey(licenseKey, env.POLAR_ORGANIZATION_ID)
        return json({ valid: true })
      } catch (error) {
        console.error('Polar license verification failed:', error)
        return json({ valid: false, error: 'License key could not be verified' }, 400)
      }
    }

    return env.ASSETS.fetch(request)
  },
}
