import { authError, authorize } from '../src/auth.js';
import { lamaAvailable } from '../src/lama.js';

export async function GET(request) {
  const status = authorize(request.headers.get('authorization'));
  if (status !== 200) return authError(status);
  return Response.json({ advanced: await lamaAvailable(), cloud: true }, { headers: { 'Cache-Control': 'no-store' } });
}
