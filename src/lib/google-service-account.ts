import crypto from 'node:crypto';

interface ServiceAccountCredentials {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

let cachedToken: CachedToken | null = null;
let cachedCreds: ServiceAccountCredentials | null | undefined = undefined;

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function getServiceAccountCredentials(): ServiceAccountCredentials | null {
  if (cachedCreds !== undefined) return cachedCreds;

  const rawJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson) {
    try {
      const normalized = rawJson.startsWith('{')
        ? rawJson
        : Buffer.from(rawJson, 'base64').toString('utf8');
      const parsed = JSON.parse(normalized) as Partial<ServiceAccountCredentials>;
      if (parsed.client_email && parsed.private_key) {
        cachedCreds = {
          client_email: parsed.client_email,
          private_key: parsed.private_key.replace(/\\n/g, '\n'),
          token_uri: parsed.token_uri || 'https://oauth2.googleapis.com/token',
        };
        return cachedCreds;
      }
    } catch {
      // Invalid JSON format
    }
  }

  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  const key = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim();
  if (email && key) {
    cachedCreds = {
      client_email: email,
      private_key: key.replace(/\\n/g, '\n'),
      token_uri: 'https://oauth2.googleapis.com/token',
    };
    return cachedCreds;
  }

  cachedCreds = null;
  return null;
}

export function hasServiceAccountConfigured(): boolean {
  return Boolean(getServiceAccountCredentials());
}

export function getServiceAccountEmail(): string | null {
  return getServiceAccountCredentials()?.client_email || null;
}

export async function getServiceAccountAccessToken(): Promise<string | null> {
  const creds = getServiceAccountCredentials();
  if (!creds) return null;

  const nowMs = Date.now();
  if (cachedToken && cachedToken.expiresAtMs > nowMs + 120_000) {
    return cachedToken.accessToken;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const tokenUri = creds.token_uri || 'https://oauth2.googleapis.com/token';

  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: creds.client_email,
      scope: 'https://www.googleapis.com/auth/drive.readonly',
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );

  const signingInput = `${header}.${claimSet}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(creds.private_key));
  const assertion = `${signingInput}.${signature}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    cache: 'no-store',
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Service Account OAuth error (HTTP ${res.status}): ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('Không nhận được access_token từ Google Service Account.');
  }

  cachedToken = {
    accessToken: data.access_token,
    expiresAtMs: nowMs + (data.expires_in || 3600) * 1000,
  };
  return cachedToken.accessToken;
}
