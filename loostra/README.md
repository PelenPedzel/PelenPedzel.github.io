# LDS777 × Loostra (Cloudflare Worker)

This is an isolated backend scaffold. Spreadshirt remains untouched. GitHub Pages must never call Loostra directly.

## Before production
- Obtain and verify Loostra Partner API credentials and seller eligibility.
- Review the official OpenAPI JSON at https://api.loostra.com/partner-docs-json. This environment could not retrieve it; this implementation follows the endpoint/field contract supplied by the project owner and must be checked against the live spec before production.
- Create Cloudflare D1 database and replace database_id in wrangler.toml.
- Set ADMIN_EMAIL and protect Worker admin routes with Cloudflare Access; configure Access to inject cf-access-authenticated-user-email.
- Set Worker secrets: `wrangler secret put LOOSTRA_API_KEY` and `wrangler secret put LOOSTRA_WEBHOOK_SECRET`.
- Never commit .env files, API keys, webhook secret, customer data, or print-file private URLs.

## Setup
```sh
cd loostra
npm install
npm test
npx wrangler d1 create lds777-loostra
npx wrangler d1 execute lds777-loostra --remote --file= schema.sql
npx wrangler secret put LOOSTRA_API_KEY
npx wrangler secret put LOOSTRA_WEBHOOK_SECRET
npx wrangler deploy
```
Correct the D1 command to use `--file=schema.sql` after copying schema.sql to the project root, or run it with the path supported by your Wrangler version. D1 schema file currently lives alongside Worker sources.

## Routes
- GET /api/loostra/health — Partner API credential check (/partner/me)
- GET /api/loostra/catalog?country=PL&currency=PLN&language=pl — paginated catalog (server-side)
- GET /api/loostra/products?id=PRODUCT_ID — product variants, print areas and shipping data
- POST /api/loostra/orders — customer submits request; stored as review, not sent to Loostra
- GET /api/loostra/admin/orders — Access-protected pending list
- POST /api/loostra/admin/orders/:id/approve — Access-protected owner approval; then posts to Loostra
- PUT /api/loostra/admin/webhook — Access-protected subscription; save returned whsec secret immediately
- POST /api/loostra/webhook — verifies HMAC and deduplicates delivery id

## Submission body
```json
{
  "customer":{"name":"Buyer","email":"buyer@example.com"},
  "recipient":{"name":"Buyer","addressLine1":"Street 1","city":"Poznan","postalCode":"60-001","countryCode":"PL"},
  "shippingMethod":"Standard",
  "items":[{"sku":"resolved-sku","quantity":1,"retailPrice":"99.00","files":[{"printAreaId":"front","url":"https://public-cdn.example/design.png"}]}]
}
```

Customer requests are stored in D1 for review. Approval triggers the Loostra order API and can charge the seller's card. Do not approve until item mapping, public print file URL, price metadata, shipping, recipient and seller payment method are checked.

## Caveats
- This initial backend does not expose wholesale costs or catalog raw data to browser clients beyond the catalog route. Before a public catalog UI is released, normalize and whitelist display fields and set retail pricing/margins; never publish Loostra production cost.
- Cloudflare Access must protect admin endpoints. The identity header is only trusted when Worker is behind the configured Access application.
- Configure webhook subscription URL to the deployed HTTPS route and include only required events.
- Add rate limiting/Turnstile and privacy/retention policy before public launch.
- API pagination data envelope shape and OpenAPI error details require confirmation against Loostra's live specification.
