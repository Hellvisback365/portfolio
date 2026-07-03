import { getBaseUrl } from '@/constants/site';

/**
 * security.txt (RFC 9116): canale standard per segnalazioni di sicurezza.
 * Trust signal a costo zero (SecurityHeaders/Observatory lo controllano).
 * Statico: valutato al build, servito dalla CDN.
 */
export const dynamic = 'force-static';

export function GET() {
  const body =
    [
      'Contact: mailto:vitopiccolini@live.it',
      'Expires: 2027-07-01T00:00:00.000Z',
      'Preferred-Languages: it, en',
      `Canonical: ${getBaseUrl()}/.well-known/security.txt`,
    ].join('\n') + '\n';

  return new Response(body, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
