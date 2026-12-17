import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['ffmpeg-static', 'ffprobe-static'],
  outputFileTracingIncludes: {
    '/api/analyze': [
      './node_modules/ffmpeg-static/ffmpeg',
      './node_modules/ffprobe-static/bin/linux/x64/ffprobe',
    ],
  },
  outputFileTracingExcludes: {
    '/api/analyze': [
      './node_modules/ffprobe-static/bin/darwin/**',
      './node_modules/ffprobe-static/bin/win32/**',
      './node_modules/ffprobe-static/bin/linux/ia32/**',
      './node_modules/ffprobe-static/bin/linux/arm64/**',
    ],
  },
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
