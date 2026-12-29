# Moving travsus to another Cloudflare account

The domain is registered at **Namecheap**; Cloudflare only runs its DNS and the site.

## What moves by itself
The deploy workflow (`.github/workflows/deploy-live.yml`) works in whatever account its
`CLOUDFLARE_API_TOKEN` GitHub secret belongs to. With a token from the new account it:
- creates the page cache (KV namespace `travsus-cache-v2`),
- creates photo storage (R2 bucket `travsus-images`) once R2 is enabled in that account,
- deploys the `travsus` worker (with its two daily schedules),
- connects travsus.com and www.travsus.com once the domain is active in that account.

## Token for the new account
My Profile > API Tokens > Create Token > "Edit Cloudflare Workers" template, then add:
Account: Workers KV Storage Edit, Workers R2 Storage Edit; Zone: DNS Edit, Zone Read,
Workers Routes Edit (zone: travsus.com, or all zones). Save it in GitHub:
Settings > Secrets and variables > Actions > `CLOUDFLARE_API_TOKEN`.

## Secrets (Worker settings)
Cloudflare never shows a secret's value again, so each one is entered again in the new
account: Workers & Pages > travsus > Settings > Variables and Secrets. Names on the old
worker (December 2026), the ones the live site uses first:

DATABASE_URL, DATABASE_URL_PLACES, DIRECT_URL, STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET,
NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY, CLERK_SECRET_KEY, NEXTAUTH_SECRET, NEXTAUTH_URL,
ACCESS_TOKEN_SECRET, CRON_SECRET, BREVO_API_KEY, SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS,
EMAIL_FROM, EMAIL_SERVER, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, FACEBOOK_CLIENT_ID,
FACEBOOK_CLIENT_SECRET, TWITTER_CLIENT_ID, TWITTER_CLIENT_SECRET, MAPBOX_ACCESS_TOKEN,
TRIPADVISOR_ACCESS_TOKEN, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, CLOUDINARY_API_KEY,
CLOUDINARY_API_SECRET, CLOUDINARY_CLOUD_NAME, CLOUDINARY_URL, SUPABASE_URL,
SUPABASE_SECRET_KEY, NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
POSTMARK_API_TOKEN, SENDGRID_API_KEY, OPENAI_API_KEY, and the NEXT_PUBLIC_* settings
(CLERK_*, COMPANY_PROFILE, COMPANY_REGISTRATION_NUMBER, EXTERNAL_SERVER, LEGAL_LOCATION,
LEGAL_NAME, PLATFROM_NAME, SITE_URL).

## DNS records to recreate in the new account (read December 2026)
The site's own A/AAAA records are created by the worker's custom domains, not by hand.

| Name | Type | Value |
|---|---|---|
| travsus.com | MX 10 | mx.zoho.eu |
| travsus.com | MX 20 | mx2.zoho.eu |
| travsus.com | MX 50 | mx3.zoho.eu |
| travsus.com | TXT | `v=spf1 include:spf.ipzmarketing.com include:zohomail.eu ~all` |
| travsus.com | TXT | `brevo-code:0ba2fdbb66aac9dd072b966638c388f1` |
| _dmarc | TXT | `v=DMARC1; p=none; rua=mailto:rua@dmarc.brevo.com` |
| brevo1._domainkey | CNAME | b1.travsus-com.dkim.brevo.com (DNS only) |
| brevo2._domainkey | CNAME | b2.travsus-com.dkim.brevo.com (DNS only) |
| zmail._domainkey | TXT | Zoho DKIM key: copy from the old account's DNS page or Zoho Mail admin |

Check the old account's DNS page for any record not listed here (it cannot be read
from outside), and use its Export button to keep a copy.

## Switching
1. Add travsus.com as a site in the new account (Free plan). Cloudflare gives two nameservers.
2. Recreate the DNS records above.
3. At Namecheap: Domain List > travsus.com > Nameservers > Custom DNS: the two new ones.
4. When the new account shows the domain as Active, run the deploy (push to `cloudflare`
   or Actions > Deploy live site > Run). The site then answers on travsus.com again.
5. Check the site and email, then remove the worker and KV namespaces from the old account.
