interface Env {
  POLAR_ACCESS_TOKEN?: string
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
  if (!env.POLAR_ACCESS_TOKEN) {
    return json({ valid: false, error: 'License verification is not configured.' }, 500)
  }
  if (!env.POLAR_ORGANIZATION_ID) {
    return json({ valid: false, error: 'POLAR_ORGANIZATION_ID is not configured.' }, 500)
  }

  try {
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
          organization_id: env.POLAR_ORGANIZATION_ID,
          label: 'Web Browser',
        }),
      },
    )

    if (activateResponse.ok) {
      return json({ valid: true })
    }

    const activatePayload = await activateResponse.json().catch(() => null) as
      | { detail?: string; error?: string }
      | null

    const validateResponse = await fetch(
      'https://api.polar.sh/v1/customer-portal/license-keys/validate',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          key: licenseKey,
          organization_id: env.POLAR_ORGANIZATION_ID,
        }),
      },
    )

    if (validateResponse.ok) {
      return json({ valid: true })
    }

    const validatePayload = await validateResponse.json().catch(() => null) as
      | { detail?: string; error?: string }
      | null
    const message = validatePayload?.detail
      || validatePayload?.error
      || activatePayload?.detail
      || activatePayload?.error
      || 'License key is invalid or inactive'

    return json({ valid: false, error: message }, 400)
  } catch (error) {
    console.error('Polar license verification failed:', error)
    return json({ valid: false, error: 'License key could not be verified' }, 400)
  }
}
