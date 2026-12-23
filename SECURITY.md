# Security Policy

## Supported Versions

Security fixes are provided for the latest release on the default branch.

## Reporting a Vulnerability

If you discover a security vulnerability in **jagAku**, please **do not** open a public issue with exploit details.

Instead, report it privately via GitHub Security Advisories or contact the repository maintainer directly with:
- A clear description of the issue and affected component(s).
- Steps to reproduce or a proof of concept.
- Potential impact and suggested remediation (if any).

## Deployment Security Best Practices

- Place jagAku behind a reverse proxy (Nginx, Caddy, or Traefik) with HTTPS enabled rather than exposing port `3000` directly.
- Set strong random values for `JAGAKU_ADMIN_PASSCODE`, `JAGAKU_SESSION_SECRET`, and `JAGAKU_AGENT_TOKEN`.
- Configure `JAGAKU_PUBLIC_URL` and `ALLOWED_HOSTS` to match your public domain.
- Never commit `.env`, `data/`, or `cloud-storage/` to version control.
- Rotate Push Agent tokens if a remote host is compromised.
