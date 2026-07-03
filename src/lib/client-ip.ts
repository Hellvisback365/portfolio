/**
 * IP client affidabile per il rate limiting.
 *
 * `x-forwarded-for` è una lista a cui il client può **anteporre** valori
 * arbitrari: usarne il primo elemento come chiave del limiter permette di
 * ruotare l'header e bypassare la finestra. Su Vercel l'edge imposta
 * `x-vercel-forwarded-for` con l'IP reale del client (non spoofabile); in sua
 * assenza si prende l'entry **più a destra** di XFF (aggiunta dal proxy più
 * vicino), mai la più a sinistra.
 */
export function getClientIp(req: Request): string {
  const vercel = req.headers.get('x-vercel-forwarded-for');
  if (vercel) return vercel.split(',')[0].trim();

  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }

  return req.headers.get('x-real-ip')?.trim() || '127.0.0.1';
}
