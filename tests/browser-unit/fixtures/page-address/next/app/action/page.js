import { revalidatePath } from 'next/cache';

export const dynamic = 'force-dynamic';

async function save(form) {
  'use server';
  globalThis.said = form.get('word');
  revalidatePath('/action');
}

export default function Page() {
  return (
    <form action={save}>
      <h1>said {String(globalThis.said)}</h1>
      <input name="word" defaultValue="one" />
      <button type="submit">Send</button>
    </form>
  );
}
