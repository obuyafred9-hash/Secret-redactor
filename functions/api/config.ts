interface Env {
  VITE_PAYSTACK_PUBLIC_KEY?: string
  NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY?: string
  PAYSTACK_PUBLIC_KEY?: string
}

export async function onRequestGet(context: { env: Env }) {
  return new Response(JSON.stringify({
    publicKey:
      context.env.VITE_PAYSTACK_PUBLIC_KEY ||
      context.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY ||
      context.env.PAYSTACK_PUBLIC_KEY ||
      '',
  }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}
