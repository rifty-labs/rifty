'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

export default function Path() {
  const [live, setLive] = useState('');
  useEffect(() => setLive(' live'), []);
  return (
    <h1>
      path {usePathname()}
      {live} <Link href="/about">about</Link>
    </h1>
  );
}
