import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';

export default function Home() {
  const [live, setLive] = useState('');
  useEffect(() => setLive(' live'), []);
  return (
    <h1>
      home {useLocation().pathname}
      {live} <Link to="/about">about</Link>
    </h1>
  );
}
