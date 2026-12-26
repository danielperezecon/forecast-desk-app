export default {
  ...(process.env.FD_STANDALONE === '1' ? { output: 'standalone' } : {}),
  poweredByHeader: false,
  devIndicators: false,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
          },
        ],
      },
    ]
  },
}
