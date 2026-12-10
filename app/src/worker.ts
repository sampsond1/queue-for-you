interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>
  }
}

function manifest(startUrl: string) {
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === '/api/manifest') {
      const requestedStartUrl = url.searchParams.get('start_url') ?? '/'
      const startUrl = /^\/q\/[A-Za-z0-9_-]+\/?(?:\?handoff=[a-f0-9]{48})?$/.test(requestedStartUrl)
        ? requestedStartUrl
        : '/'
      return manifest(startUrl)
    }

    if (/^\/q\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) {
      const response = await env.ASSETS.fetch(request)
      const contentType = response.headers.get('Content-Type') ?? ''
      if (!contentType.includes('text/html')) return response

      const html = await response.text()
      const manifestUrl = `/api/manifest?start_url=${encodeURIComponent(`${url.pathname}${url.search}`)}`
      const rewrittenHtml = html.replace(
        /<link\s+rel="manifest"\s+href="[^"]*"\s*\/>/,
        `<link rel="manifest" href="${manifestUrl}" />`,
      )
      const headers = new Headers(response.headers)
      headers.delete('Content-Length')
      headers.delete('Content-Encoding')
      return new Response(rewrittenHtml, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    }

    return env.ASSETS.fetch(request)
  },
}
