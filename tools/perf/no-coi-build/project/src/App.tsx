import { ListCheck } from '@gravity-ui/icons';
import { Icon, Spin, Text } from '@gravity-ui/uikit';
import { Suspense, lazy } from 'react';
import { Link, Route, Routes } from 'react-router';
import styles from './App.module.css';
import { Tasks } from './Tasks';
import logo from './logo.svg';

const About = lazy(() => import('./About'));

export function App() {
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <img src={logo} alt="" width={24} height={24} />
        <Icon data={ListCheck} />
        <Text variant="header-1">Tasks</Text>
        <Link to="/about">About</Link>
      </header>
      <Suspense fallback={<Spin />}>
        <Routes>
          <Route path="/" element={<Tasks />} />
          <Route path="/about" element={<About />} />
        </Routes>
      </Suspense>
    </main>
  );
}
