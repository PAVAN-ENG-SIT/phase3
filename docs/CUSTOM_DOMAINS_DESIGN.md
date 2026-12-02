# Custom Domains Design (Phase 4.4 — Design Only)

This document specifies how user-owned custom domains (e.g. `app.example.com`) will be supported in a future phase without compromising tenant isolation or monitoring.

## 1. DNS Verification (TXT Record)
- User requests to attach `custom_domain` to their owned deployment `slug`.
- Platform API generates a random verification token (`nidams-verify-<32hex>`) and stores `(domain, slug, user_id, token, verified_at=null)` in Supabase `custom_domains` (RLS: `auth.uid() = user_id`).
- User creates a `TXT` record at `_nidams-challenge.<custom_domain>` with value `<token>`, plus a `CNAME` pointing `<custom_domain>` to `apps.<platform_domain>`.
- Background verifier queries DNS-over-HTTPS / `dns.resolveTxt` and marks `verified_at = now()` only when the exact token matches.

## 2. Certificate Issuance Per Domain
- Once DNS is verified, issue a TLS certificate per custom domain:
  - **ALB + ACM:** Request ACM cert with DNS validation, or terminate TLS at Caddy/Envoy proxy using ACME HTTP-01/DNS-01 with Let's Encrypt.
  - Attach SNI certificate to the ALB listener (limit 25 certs/ALB) or ACME-enabled edge proxy.

## 3. Ownership & Routing Checks
- `edge-proxy` resolves `Host` header:
  1. If `Host` ends with `APP_DOMAIN_SUFFIX`, extract `slug` directly.
  2. Otherwise look up `custom_domains:<host>` in Redis (populated from verified Supabase `custom_domains` rows). Reject unverified or unknown hosts with `404` and emit **no** `security:requests` event.
- Enforce unique `domain` constraint in `custom_domains` so two users cannot claim the same domain.

## 4. Abuse Controls
- Block apex/wildcard platform domains and reserved labels.
- Rate-limit domain additions and DNS re-checks per user (e.g. max 5 domains/user, max 10 checks/hour).
- Integrate Safe Browsing / phishing blocklist checks before activating a custom domain; auto-suspend on abuse reports.
