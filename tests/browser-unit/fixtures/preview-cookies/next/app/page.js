import { cookies } from 'next/headers';

export default async function Page() {
  const user = (await cookies()).get('user')?.value;
  return (
    <>
      <h1>user {user ?? 'nobody'}</h1>
      <form id="login" method="post" action="/login">
        <input name="user" defaultValue="ann" />
      </form>
    </>
  );
}
