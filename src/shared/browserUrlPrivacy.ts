const CREDENTIAL_PARAMETER = /^(?:code|state|nonce|ticket|otp|pin|auth|authorization|pass|passwd|pwd|key|sig|signature|session|token|jwt|saml(?:request|response)|relaystate|(?:oauth|authorization|auth|verification|reset|recovery|activation|invitation)code|code(?:verifier|challenge)|x(?:amz|goog)(?:credential|signature|securitytoken))$|(?:password|secret|credential|(?:api|private|secret|signing)key|accesskey(?:id)?|accesstoken|refreshtoken|idtoken|authtoken|bearertoken|session(?:id|key|token)|csrftoken|xsrftoken)$/u;
const EMBEDDED_PARAMETER = /(?:^|[?&#;\s{])["']?([\p{L}\p{N}_.\[\]-]+)["']?\s*[:=]/gu;
const SENSITIVE_ROUTE = /(?:^|[^a-z])(?:reset|recover|recovery|verify|verification|activate|activation|invite|invitation|redeem|token|secret|password|passwd|credential|authorization|oauth\d*|sso|saml|auth|callback|session|magic[-_ ]?link|api[-_ ]?key|otp|resetpassword|passwordreset)(?:$|[^a-z])/iu;
const CREDENTIAL_VALUE = /(?:\b(?:gh[pousr]_|github_pat_|glpat-|xox[baprs]-|(?:sk|pk|rk)-(?:live|test)-|AKIA[A-Z0-9]{16}\b|AIza[\w-]{35}\b|eyJ[A-Za-z0-9_-]+\.)|\bBearer\s|-----BEGIN |\b(?:https?|wss?):\/\/[^/?#\s]*@)/iu;
const OPAQUE_VALUE = /(?:^[A-Za-z0-9_+/-]{28,}={0,2}$|^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$)/iu;

function decodeComponent(value: string): string | null {
  try {
    for (let pass = 0; /%[0-9a-f]{2}/iu.test(value) && pass < 3; pass++) value = decodeURIComponent(value);
    return /[\u0000-\u001f\u007f]|%[0-9a-f]{2}/iu.test(value) ? null : value;
  } catch { return null; }
}

export function browserSafePath(pathname: string): string {
  return safePath(pathname, '[redacted]', true);
}

function safePath(pathname: string, marker: string, redactOpaque: boolean): string {
  const segments = pathname.split('/');
  const index = segments.findIndex((raw) => {
    const segment = decodeComponent(raw);
    return segment === null || /[\\/?#;=]/u.test(segment) || SENSITIVE_ROUTE.test(segment.replace(/([a-z0-9])([A-Z])/gu, '$1-$2'))
      || CREDENTIAL_VALUE.test(segment) || (redactOpaque && OPAQUE_VALUE.test(segment));
  });
  if (index < 0) return pathname;
  return [...segments.slice(0, index), marker].join('/') || '/';
}

function isCredentialParameter(key: string): boolean {
  return key.split(/[.\[\]]/u).some((part) => {
    const normalized = part.replace(/([a-z0-9])([A-Z])/gu, '$1-$2').toLowerCase();
    return CREDENTIAL_PARAMETER.test(normalized.replace(/[^a-z0-9]/gu, '')) || /[-_\s](?:token|signature)$/u.test(normalized);
  });
}

function hasCredentialValue(value: string): boolean {
  if (CREDENTIAL_VALUE.test(value)) return true;
  for (const match of value.matchAll(EMBEDDED_PARAMETER)) if (isCredentialParameter(match[1]!)) return true;
  if (!/^(?:https?:\/\/|\/)/iu.test(value)) return false;
  const url = URL.parse(value, 'https://example.invalid');
  return Boolean(url && safePath(url.pathname, '', false) !== url.pathname);
}

function historyParameters(query: string): string {
  return query.split('&').filter((pair) => {
    const equal = pair.indexOf('=');
    const key = decodeComponent((equal < 0 ? pair : pair.slice(0, equal)).replaceAll('+', ' '));
    if (key === null || isCredentialParameter(key) || hasCredentialValue(key)) return false;
    if (equal < 0) return true;
    const value = decodeComponent(pair.slice(equal + 1).replaceAll('+', ' '));
    return value !== null && !hasCredentialValue(value);
  }).join('&');
}

function historyFragment(fragment: string): string {
  const split = fragment.indexOf('?');
  const route = split < 0 ? fragment : fragment.slice(0, split);
  if (route.includes('=') || route.includes('&')) return historyParameters(fragment);
  if (CREDENTIAL_VALUE.test(route) || safePath(route, '', false) !== route) return '';
  const query = split < 0 ? '' : historyParameters(fragment.slice(split + 1));
  return query ? `${route}?${query}` : route;
}

export function redactEmbeddedBrowserUrls(text: string): string {
  return text.replace(/\bhttps?:\/\/[^\s<>"'`\\]+/giu, (match) => {
    const candidate = match.replace(/[.,!?;:)\]}]+$/u, '');
    const url = URL.parse(candidate.replace(/&(?:amp|#0*38|#x0*26);/giu, '&'));
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return match;
    const original = url.href;
    const pathname = url.pathname;
    restorableUrlWithoutSecrets(url);
    if (url.pathname !== pathname) url.pathname = browserSafePath(pathname);
    return url.href === original ? match : `${url.href}${match.slice(candidate.length)}`;
  });
}

export function restorableUrlWithoutSecrets(url: URL): string {
  url.username = '';
  url.password = '';
  const pathname = safePath(url.pathname, '', false);
  const sensitivePath = pathname !== url.pathname;
  if (sensitivePath) url.pathname = pathname;
  url.search = sensitivePath ? '' : historyParameters(url.search.slice(1));
  url.hash = sensitivePath ? '' : historyFragment(url.hash.slice(1));
  return url.href;
}
