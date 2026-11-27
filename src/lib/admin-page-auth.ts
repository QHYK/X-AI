import { cookies } from 'next/headers.js';
import { redirect } from 'next/navigation.js';
import { hasAdminSessionCookie } from './admin-auth.js';

/** Check each server-rendered Admin entry before it reads protected data. */
export async function requireAdminPageSession(): Promise<void> {
  if (!(await hasAdminSessionCookie((await cookies()).toString()))) {
    redirect('/login');
  }
}
