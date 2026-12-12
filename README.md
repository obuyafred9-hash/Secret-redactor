# Secret Redactor

A 100% client-side PII and secret redaction app built with React, Vite, TypeScript, Tailwind CSS, pdf.js, and pdf-lib.

## Privacy

- Text, file, image, and PDF processing runs in the browser.
- No redaction payload is sent to an application server.
- The app does not load analytics or tracking scripts.
- Paystack loads only when the buyer explicitly starts checkout.
- DevTools Network will show no redaction data uploads.

## Local development

```bash
npm install
npm run dev
```

Create a local environment file:

```bash
cp .env.example .env
```

Set `VITE_PAYSTACK_PUBLIC_KEY` to a Paystack public key. This value is safe and expected to be visible in browser code.

## Cloudflare Pages deployment

1. Push this repository to GitHub.
2. Create a Cloudflare Pages project and connect the repository.
3. Use build command `npm run build`.
4. Set build output directory `dist`.
5. Add server-side environment variables in **Cloudflare Pages > Settings > Environment variables**:
   - `PAYSTACK_SECRET_KEY`: your Paystack secret key.
   - `PRO_ACTIVATION_SIGNING_KEY`: a random HMAC signing secret.
6. Deploy.

The verification endpoint is `functions/api/verify-paystack.ts`. It calls Paystack's server-side verification API and creates an opaque signed activation token. It is only reachable through Pages Functions and does not expose the secret key.

Generate a signing secret:

```bash
openssl rand -hex 32
```

Never prefix `PAYSTACK_SECRET_KEY` or `PRO_ACTIVATION_SIGNING_KEY` with `VITE_`.

## Freemium behavior

- Text paste redactions are unlimited.
- The free tier allows two file redactions per local calendar day.
- File counts are tracked in `localStorage`.
- Pro unlocks unlimited file use, batch processing, multi-page PDF export, and saved custom regex rules.
- A buyer can restore a verified purchase by entering the Paystack transaction reference in the pricing modal.

## Scripts

```bash
npm run dev
npm run build
npm run preview
```