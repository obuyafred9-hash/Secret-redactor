interface Env {
  POLAR_ACCESS_TOKEN?: string
  POLAR_PRODUCT_ID?: string
}

export async function onRequestGet(context: { env: Env }) {
  return new Response(JSON.stringify({
    checkoutConfigured:
      Boolean(context.env.POLAR_ACCESS_TOKEN && context.env.POLAR_PRODUCT_ID),
  }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}
