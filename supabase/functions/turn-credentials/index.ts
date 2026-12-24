/**
 * AVENORA — Supabase Edge Function: turn-credentials
 * POST /functions/v1/turn-credentials  →  { iceServers: [...] }
 *
 * Gives a signed-in AVENORA user short-lived Cloudflare TURN credentials so
 * live video can be relayed when a phone network blocks direct connections.
 *
 * The Firebase ID token is sent in `x-firebase-token`. `Authorization` carries
 * the Supabase anon key, so Supabase's default JWT check can stay switched on.
 *
 * Secrets (Supabase dashboard → Edge Functions → Secrets):
 *   CLOUDFLARE_TURN_KEY_ID     — the TURN key's ID
 *   CLOUDFLARE_TURN_API_TOKEN  — the TURN key's API token (never put it in the site)
 */

const FIREBASE_WEB_API_KEY = Deno.env.get('FIREBASE_WEB_API_KEY') || 'AIzaSyDnEEYamIVYfn7l6sPPS1Dp2fWJE34OXlI';
const TTL_SECONDS = 12 * 60 * 60; // longer than a typical live

const CORS_HEADERS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-firebase-token',
};

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function isSignedIn(idToken: string): Promise<boolean> {
  const resp = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_WEB_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    },
  );
  const data = await resp.json();
  return resp.ok && !!data.users?.[0]?.localId;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== 'POST') return reply(405, { message: 'Method not allowed' });

  try {
    const idToken = req.headers.get('x-firebase-token');
    if (!idToken || !(await isSignedIn(idToken))) return reply(401, { message: 'Sign in required' });

    const keyId    = Deno.env.get('CLOUDFLARE_TURN_KEY_ID')?.trim();
    const apiToken = Deno.env.get('CLOUDFLARE_TURN_API_TOKEN')?.trim();
    if (!keyId || !apiToken) return reply(503, { message: 'TURN secrets not set' });

    const resp = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${apiToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl: TTL_SECONDS }),
      },
    );
    if (!resp.ok) {
      console.error('Cloudflare TURN error', resp.status, await resp.text());
      return reply(502, { message: `Cloudflare refused the TURN key (${resp.status})` });
    }

    // Browsers block port 53, so those addresses would only cause delays.
    const { iceServers } = await resp.json();
    const usable = [iceServers].flat()
      .map((s) => ({ ...s, urls: [s.urls].flat().filter((u: string) => !/:53(\?|$)/.test(u)) }))
      .filter((s) => s.urls.length);
    return reply(200, { iceServers: usable });
  } catch (err) {
    console.error('turn-credentials failed', err);
    return reply(500, { message: 'Could not get TURN credentials' });
  }
});
