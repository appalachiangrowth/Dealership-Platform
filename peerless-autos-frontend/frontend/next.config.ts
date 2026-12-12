import type { NextConfig } from 'next';
import { frameAncestors } from './lib/origins';

const API = (process.env.API_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000').replace(/\/+$/, '');

const nextConfig: NextConfig = {
  // The theme templates are read from disk at runtime: include them in the server build.
  // (+ the iPhone photo converter served at /pa-lib/heic2any.js for the trade-in photo uploads)
  outputFileTracingIncludes: { '/[[...path]]': ['./themes/**/*', './node_modules/heic2any/dist/*.js'] },
  async rewrites() {
    return {
      // Vehicle photos and logos are stored by the backend; serve them from the dealer's own domain (uploads/…)
      beforeFiles: [{ source: '/uploads/:path*', destination: `${API}/uploads/:path*` }],
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    return [
      { source: '/themes/:path*', headers: [{ key: 'Cache-Control', value: 'public, max-age=3600, must-revalidate' }] },
      // design files: links from the templates carry ?v=<file stamp> (lib/engine.ts {%asset%}) -> cached for a year; the
      // same file without ?v= (url(...) inside CSS) -> an hour, then checked again, so a re-uploaded design shows at once
      // (the later rule wins when both match)
      { source: '/themes/:path*', has: [{ type: 'query', key: 'v' }], headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
      // The Peerless Dealer Portal (https://peerlessautosales1.com/admin) shows this site (https://www.peerlessautosales1.com)
      // in its Design / Content / Pages preview: allow being framed by it. Never send X-Frame-Options (it would block that).
      // The page responses set the same rule themselves (lib/backend.ts securityHeaders); this covers everything else.
      { source: '/:path*', headers: [{ key: 'Content-Security-Policy', value: frameAncestors() }] },
    ];
  },
};

export default nextConfig;
