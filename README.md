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
Set `paystack_test_secret_key` and `paystack_secret_key` to your test and live server-only secret keys. The verification endpoint selects the matching secret from `VITE_PAYSTACK_PUBLIC_KEY`; use `pk_test_*` with `sk_test_*`, or `pk_live_*` with `sk_live_*`. Never put either secret in a `VITE_*` variable.

## Cloudflare Workers deployment

1. Push this repository to GitHub.
2. Create a Cloudflare Workers project and connect the repository.
3. Use build command `npm run build`.
4. Set the build output directory to `dist`.
5. Add both server-only secrets as Worker secrets:

```bash
npx wrangler secret put paystack_test_secret_key
npx wrangler secret put paystack_secret_key
```
6. Deploy.

The verification endpoint is `src/worker.ts` at `/api/verify-paystack`. It calls Paystack's server-side verification API and does not expose the secret key.

Never prefix either Paystack secret key with `VITE_`.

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
npm run deploy
```