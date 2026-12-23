# Contributing to jagAku

Thank you for your interest in improving **jagAku**!

## Development Setup

1. Fork and clone the repository.
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env` if you want to customize local settings.
4. Start the development server:
   ```bash
   npm run dev
   ```

## Guidelines

- Keep monitoring features **lightweight** — prefer reusing existing telemetry payloads and caching slow external checks (e.g., RDAP, `docker system df`, S.M.A.R.T).
- Keep the Push Agent script self-contained and compatible with standard Linux/POSIX shells without requiring Node.js on remote servers.
- Follow existing TypeScript and Tailwind CSS conventions.
- Run type-checking and a production build before opening a pull request:
  ```bash
  npm run lint
  npm run build
  ```
- Never include personal credentials, server IPs, or private URLs in commits or scripts.

## Pull Requests

- Describe what changed and why.
- Include screenshots for UI changes.
- Keep pull requests focused on a single feature or fix.
