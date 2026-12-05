# Deployment notes (template, not exercised)

Target: one Linux VM with Docker. Nothing here has been run; HTTPS, DNS and backup evidence must come from your own environment.

1. **VM and DNS.** Point `app.<domain>` and `api.<domain>` A records at the VM. Open only 80/443 (and SSH). PostgreSQL is bound to loopback in Compose; keep it that way.
2. **Secrets.** Create `/opt/streamsphere/.env` on the VM with `openssl rand -base64 48` values and `NODE_ENV=production` (the API refuses to start with development secrets). Never commit it; CI uses repository secrets only for the SSH key.
3. **Reverse proxy.** Run Caddy (`ops/Caddyfile`) in the same Compose network for automatic HTTPS; remove the published `4000`/`3000` ports once it is in front. Set `PUBLIC_API_URL=https://api.<domain>` and `CORS_ORIGIN=https://app.<domain>`, then rebuild `web` (the URL is baked in at build time).
4. **Resource limits.** `processor` is capped at 1.5 CPU / 1 GiB in `docker-compose.yml` so transcoding cannot starve the API; adjust to the VM.
5. **Object storage/CDN.** The `media` volume and `/cdn` route are sandbox stand-ins. For a real bucket, replace the upload PUT target and `signedUrl` with the provider's presigned URLs; the token/session logic is unchanged.
6. **Monitoring.** Scrape `/metrics`, alert on `/readyz` failures, dead-job count and 5xx rate. Logs are JSON on stdout.
7. **Backups.** Schedule `ops/backup.sh` (cron/systemd), copy dumps off the VM, and keep the "restore verified" output as evidence.
8. **Release.** Merge to `main` after CI is green; the `deploy-staging` job is a template that SSHes in and runs `docker compose up -d --build`.
