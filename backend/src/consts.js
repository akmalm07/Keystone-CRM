export function isAllowedLocalHttpOrigin(value) {
  if (process.env.ALLOW_LOCAL_HTTP !== 'true') return false;
  try {
    const origin = new URL(value);
    return origin.origin === value && origin.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  } catch {
    return false;
  }
}

export const cookieJson = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production' && !isAllowedLocalHttpOrigin(process.env.FRONTEND_URL),
  sameSite: 'lax',
}
