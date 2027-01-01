// HTTP security headers for every response, and a cross-site request check for the API.

// The page loads only its own scripts, styles, fonts, images and models. 'wasm-unsafe-eval'
// lets the detection models compile their WebAssembly; storage.googleapis.com is the
// fallback location for the MediaPipe models if a local copy is missing.
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "media-src 'self' blob:",
  "connect-src 'self' https://storage.googleapis.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export const PERMISSIONS_POLICY = 'camera=(self), microphone=(self), display-capture=(self), fullscreen=(self), geolocation=(), payment=(), usb=()';

export function securityHeaders(req, res, next) {
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  // Browsers ignore HSTS over plain HTTP, so it is only sent on HTTPS.
  if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

// Requests that change data must come from the app itself: they carry a custom header,
// which other sites cannot add without a CORS permission this server never grants, and
// any Origin they send must be this site.
export const REQUEST_HEADER = 'X-Requested-With';
export const REQUEST_HEADER_VALUE = 'exam-monitor';

export function sameOriginWrites(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (req.get(REQUEST_HEADER) !== REQUEST_HEADER_VALUE) {
    return res.status(403).json({ error: 'Request rejected: missing application header' });
  }
  const origin = req.get('origin');
  if (origin) {
    let host = null;
    try { host = new URL(origin).host; } catch { /* invalid origin */ }
    if (host !== req.get('host')) return res.status(403).json({ error: 'Request rejected: cross-site origin' });
  }
  next();
}
