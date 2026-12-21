interface Env {
  POLAR_ACCESS_TOKEN?: string
  POLAR_PRODUCT_ID?: string
  POLAR_ORGANIZATION_ID?: string
}

export async function onRequestGet(context: { env: Env }) {
  return new Response(JSON.stringify({
    checkoutConfigured:
      Boolean(context.env.POLAR_ACCESS_TOKEN && context.env.POLAR_PRODUCT_ID),
    licenseConfigured:
      Boolean(context.env.POLAR_ACCESS_TOKEN && context.env.POLAR_ORGANIZATION_ID),
    requiredEnvironmentVariables: [
      'POLAR_ACCESS_TOKEN',
      'POLAR_PRODUCT_ID',
      'POLAR_ORGANIZATION_ID',
    ],
  }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}
