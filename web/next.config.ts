import type { NextConfig } from 'next';

const csp = [
  "default-src 'self'",
  // Next.js needs inline scripts. 'unsafe-eval' is only for its dev server.
  `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  // Nothing on the page can load from, or send to, any other site.
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

const config: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  experimental: {
    proxyTimeout: 180_000,
    // Past this size Next.js cuts the body short and the API waits for the rest
    // until it times out. Keep it above the API's 25 MB limit so the API answers.
    proxyClientMaxBodySize: '30mb',
  },
  // Same origin for pages and API, so the session cookie needs no CORS.
  // Read at build time; the Dockerfile sets it.
  rewrites: async () => [{ source: '/api/:path*', destination: `${process.env.API_URL ?? 'http://localhost:4000'}/api/:path*` }],
  headers: async () => [{
    source: '/((?!api/).*)',
    headers: [
      { key: 'content-security-policy', value: csp },
      { key: 'x-content-type-options', value: 'nosniff' },
      { key: 'referrer-policy', value: 'same-origin' },
    ],
  }],
};

export default config;
