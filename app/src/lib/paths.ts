const basePath = import.meta.env.BASE_URL.replace(/\/$/, '')

export const homePath = basePath || '/'

export function queuePath(publicId: string) {
  return `${basePath}/q/${publicId}`
}

export function publicQueueIdFromPath(pathname: string) {
  const appPath = basePath && pathname.startsWith(`${basePath}/`)
    ? pathname.slice(basePath.length)
    : pathname
  return appPath.match(/^\/q\/([^/]+)\/?$/)?.[1] ?? null
}
