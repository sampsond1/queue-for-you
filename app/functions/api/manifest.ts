interface PagesContext {
  request: Request
}

export function onRequest({ request }: PagesContext) {
  const requestUrl = new URL(request.url)
  const requestedStartUrl = requestUrl.searchParams.get('start_url') ?? '/'
  const startUrl = /^\/q\/[A-Za-z0-9_-]+\/?$/.test(requestedStartUrl)
    ? requestedStartUrl
    : '/'

  return new Response(JSON.stringify({
    name: 'Queue for You',
    short_name: 'Queue for You',
    start_url: startUrl,
    scope: '/',
    display: 'standalone',
    background_color: '#faf8f5',
    theme_color: '#faf8f5',
    icons: [{ src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
  }), {
    headers: {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}
