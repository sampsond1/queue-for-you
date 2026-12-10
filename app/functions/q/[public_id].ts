interface PagesContext {
  request: Request
  next: () => Promise<Response>
  params: { public_id: string }
}

export async function onRequest({ request, next, params }: PagesContext) {
  const response = await next()
  const publicId = params.public_id
  if (!/^[A-Za-z0-9_-]+$/.test(publicId)) return response

  const contentType = response.headers.get('Content-Type') ?? ''
  if (!contentType.includes('text/html')) return response

  const url = new URL(request.url)
  const startUrl = url.pathname
  const manifestUrl = `/manifest.webmanifest?start_url=${encodeURIComponent(startUrl)}`
  const html = await response.text()
  const rewrittenHtml = html.replace(
    /<link\s+rel="manifest"\s+href="[^"]*"\s*\/>/,
    `<link rel="manifest" href="${manifestUrl}" />`,
  )

  const headers = new Headers(response.headers)
  headers.delete('Content-Length')
  return new Response(rewrittenHtml, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}
