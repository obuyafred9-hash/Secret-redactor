# Secret Redactor

A 100% client-side PII and secret redaction app built with React, Vite, TypeScript, Tailwind CSS, pdf.js, and pdf-lib.

## Privacy

- Text, file, image, and PDF processing runs in the browser.
- No redaction payload is sent to an application server.
- The app does not load analytics or tracking scripts.
- Polar loads only when the buyer explicitly starts checkout.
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

Set `POLAR_ACCESS_TOKEN`, `POLAR_PRODUCT_ID`, and `POLAR_ORGANIZATION_ID` in the deployment environment.

## Cloudflare Pages deployment

1. Push this repository to GitHub.
2. Create a Cloudflare Pages project and connect the repository.
3. Use build command `npm run build`.
4. Set the build output directory to `dist`.
5. In **Cloudflare Dashboard > Workers & Pages > secret-redactor > Settings > Environment variables > Production**, add `POLAR_ACCESS_TOKEN`, `POLAR_PRODUCT_ID`, and `POLAR_ORGANIZATION_ID`.
6. Deploy.

Payments use the Polar Checkout API. Checkout creation uses the configured Polar product, and license verification uses the configured organization and product benefit.

## Freemium behavior

- Text paste redactions are unlimited.
- The free tier allows two file redactions per local calendar day.
- File counts are tracked in `localStorage`.
- Pro unlocks unlimited file use, batch processing, multi-page PDF export, and saved custom regex rules.
- A buyer can restore a verified purchase by entering the Polar license key in the pricing modal.

## Scripts

```bash
npm run dev
npm run build
npm run preview
npm run deploy
```