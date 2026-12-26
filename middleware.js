import { authError, authorize } from './src/auth.js';
import { next } from '@vercel/functions';

export const config = { runtime: 'nodejs' };

export default function middleware(request) {
  const status = authorize(request.headers.get('authorization'));
  if (status !== 200) return authError(status);
  return next();
}
