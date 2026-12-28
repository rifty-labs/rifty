import { Form } from 'react-router';

/** React Router takes an action only from its own origin. */
export const action = async ({ request }) => ({ said: (await request.formData()).get('word') });

export default function Word({ actionData }) {
  return (
    <>
      <h1>{`said ${actionData?.said ?? 'nothing'}`}</h1>
      <Form method="post">
        <input name="word" />
        <button type="submit">say</button>
      </Form>
    </>
  );
}
