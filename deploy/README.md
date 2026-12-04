# Hosting Qythera on a VPS

Live: https://qythera.xyz (www.qythera.xyz redirects here). The old address https://qythera.202-155-16-206.sslip.io still serves the same site, so that older agent versions that call that address keep working.

- VPS `202.155.16.206` (Ubuntu 20.04). The site is in `/opt/qvault`, run by the systemd service `qvault` (user `qvault`, `127.0.0.1:8417`).
- The Caddy already on the VPS handles HTTPS. Its block is at the very bottom of `/etc/caddy/Caddyfile`. The old address `qvault.202-155-16-206.sslip.io` is permanently redirected to the new address. Backups: `Caddyfile.bak-20261204-082213-pre-qvault` (before this site existed) and `Caddyfile.bak-20261204-084526-pre-qythera` (before the address change).
- Deploy login uses the key `~/.ssh/qvault_deploy` (comment `qvault-deploy` in `/root/.ssh/authorized_keys`). Delete that line to revoke access.

## Updating the site
After the packages in `release/` or the pages in `web/` change (regenerate `release/SHA256SUMS` first if the packages changed):
```
sh deploy/bundle.sh
scp -i ~/.ssh/qvault_deploy deploy/qvault-site.tar.gz root@202.155.16.206:/tmp/
ssh -i ~/.ssh/qvault_deploy root@202.155.16.206 "tar xzf /tmp/qvault-site.tar.gz -C /opt/qvault && rm /tmp/qvault-site.tar.gz && systemctl restart qvault"
```

## Switching to your own domain
Point an A record (e.g. `qythera.tensorate.xyz`) to `202.155.16.206`, change the address in the Caddy block, then run `caddy validate --config /etc/caddy/Caddyfile && systemctl reload caddy`. The installer commands on the site update on their own.

## Shared key for the agent

The server forwards agent requests that have no key to NVIDIA and Anthropic using the owner's key (`web/shared-ai.mjs`). The keys exist only on the VPS, in `/etc/qvault/shared-keys.env` (root, mode 600), read by systemd through `EnvironmentFile=`:

```
QYTHERA_SHARED_NVIDIA_KEY=...
QYTHERA_SHARED_ANTHROPIC_KEY=...
```

After changing it: `systemctl restart qvault`. A provider whose key is empty responds "isn't set up on this server". The daily count is in `/var/lib/qvault/shared-usage.json` (`StateDirectory=`); the limits are `LIMITS` in `web/shared-ai.mjs`.
