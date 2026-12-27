import { useEffect, useState } from 'react';
import { useLoaderData, useLocation } from 'react-router';

export const loader = ({ request }) => ({ path: new URL(request.url).pathname });

export default function About() {
  const [live, setLive] = useState('');
  useEffect(() => setLive(' live'), []);
  return (
    <h1>
      about {useLocation().pathname} {useLoaderData().path}
      {live}
    </h1>
  );
}
