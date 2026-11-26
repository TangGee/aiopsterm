export const defaultInfoflowApiDomain = 'api.im.baidu.com'

export const normalizeInfoflowApiDomain = (value?: string): string => {
  if (value !== undefined && typeof value !== 'string') throw new Error('IM_GATEWAY_INFOFLOW_API_DOMAIN_INVALID')
  const domain = value?.trim().toLowerCase() || defaultInfoflowApiDomain
  if (domain.length > 253 || !domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error('IM_GATEWAY_INFOFLOW_API_DOMAIN_INVALID')
  }
  return domain
}

export const infoflowApiOrigin = (value?: string): string => {
  const domain = normalizeInfoflowApiDomain(value)
  // The documented internal endpoint uses HTTP; public and custom domains use HTTPS.
  return `${domain === 'apiin.im.baidu.com' ? 'http' : 'https'}://${domain}`
}
