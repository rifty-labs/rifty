import { useEffect, useState } from 'react';

export function Form({ onSend }) {
  const [count, setCount] = useState(0);
  const [name, setName] = useState('');
  const [status, setStatus] = useState('loading');
  useEffect(() => {
    const timer = setTimeout(() => setStatus('loaded'), 20);
    return () => clearTimeout(timer);
  }, []);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSend(name);
      }}
    >
      <button type="button" onClick={() => setCount(count + 1)}>
        clicked {count}
      </button>
      <input aria-label="name" value={name} onChange={(event) => setName(event.target.value)} />
      <p>{status}</p>
      <button type="submit">send</button>
    </form>
  );
}
