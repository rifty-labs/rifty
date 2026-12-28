import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

export async function POST(request) {
  const user = (await request.formData()).get('user');
  (await cookies()).set('user', user, { httpOnly: true });
  return NextResponse.redirect(new URL('/', request.url), 303);
}
