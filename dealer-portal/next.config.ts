import type { NextConfig } from 'next';
import path from 'path';

const nextConfig: NextConfig = {
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: '**' },
      { protocol: 'http', hostname: '**' },
    ],
  },
  webpack: (config) => {
    config.resolve.alias['@'] = path.resolve(__dirname);
    return config;
  },
  async headers() {
    return [{ source: '/:path*', headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }] }];
  },
  // /api/*, /uploads/* and /themes/* go to the backend through route handlers with hard time limits
  // (app/api/[...path]/route.ts, lib/backend-proxy.ts) instead of rewrites, which could wait forever and keep a
  // Node worker busy on the web host.
};

export default nextConfig;
