/** What people type in projects made by create-vite, Nest, Next and Express, one line a step. */
export interface Sequence {
  readonly name: string;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  /** `- name` takes the line out of package.json and installs. */
  readonly steps: readonly string[];
  readonly tier?: 'no-coi';
}

const REACT = { react: '^19.1.0', 'react-dom': '^19.1.0' };
const VITE_REACT = { vite: '^7.1.0', '@vitejs/plugin-react': '^5.0.0' };
const ESLINT = {
  eslint: '^9.33.0',
  '@eslint/js': '^9.33.0',
  'eslint-plugin-react-hooks': '^5.2.0',
  'eslint-plugin-react-refresh': '^0.4.20',
  globals: '^16.3.0',
};
const NEST = {
  '@nestjs/common': '^11.0.1',
  '@nestjs/core': '^11.0.1',
  '@nestjs/platform-express': '^11.0.1',
  'reflect-metadata': '^0.2.2',
  rxjs: '^7.8.1',
};
const EXPRESS = { express: '^4.21.0' };
const TYPES = { typescript: '~5.8.3', '@types/node': '^22.0.0' };

export const SEQUENCES: readonly Sequence[] = [
  // create-vite
  {
    name: 'vite react-ts, router, vite 7 to 8',
    dependencies: REACT,
    devDependencies: {
      ...VITE_REACT,
      ...ESLINT,
      typescript: '~5.8.3',
      '@types/react': '^19.1.10',
      '@types/react-dom': '^19.1.7',
      'typescript-eslint': '^8.39.1',
    },
    steps: ['npm install react-router-dom', 'npm install -D vite@8', '- react-router-dom'],
  },
  {
    name: 'vite react, tailwind 4, zustand',
    dependencies: REACT,
    devDependencies: VITE_REACT,
    steps: ['npm install -D tailwindcss @tailwindcss/vite', 'npm install zustand clsx'],
  },
  {
    name: 'vite react, react 18 to 19',
    dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
    devDependencies: VITE_REACT,
    steps: ['npm install react@19 react-dom@19', 'npm install @tanstack/react-query'],
  },
  {
    name: 'vite react, mui',
    dependencies: REACT,
    devDependencies: VITE_REACT,
    steps: ['npm install @mui/material @emotion/react @emotion/styled', 'npm install axios'],
  },
  {
    name: 'vite vue-ts, pinia, router',
    dependencies: { vue: '^3.5.18' },
    devDependencies: {
      vite: '^7.1.2',
      '@vitejs/plugin-vue': '^6.0.1',
      '@vue/tsconfig': '^0.7.0',
      'vue-tsc': '^3.0.5',
      typescript: '~5.8.3',
    },
    steps: ['npm install pinia vue-router', 'npm install -D sass', '- pinia'],
  },
  {
    name: 'vite svelte',
    devDependencies: {
      svelte: '^5.38.1',
      vite: '^7.1.2',
      '@sveltejs/vite-plugin-svelte': '^6.1.1',
    },
    steps: ['npm install -D svelte-check typescript', 'npm install -D vitest'],
  },
  {
    name: 'vite preact',
    dependencies: { preact: '^10.27.0' },
    devDependencies: { vite: '^7.1.2', '@preact/preset-vite': '^2.10.2' },
    steps: ['npm install @preact/signals', 'npm install preact-router'],
  },
  {
    name: 'vite solid',
    dependencies: { 'solid-js': '^1.9.9' },
    devDependencies: { vite: '^7.1.2', 'vite-plugin-solid': '^2.11.8' },
    steps: ['npm install @solidjs/router', 'npm install -D sass-embedded@1.100.0'],
  },
  {
    name: 'vite lit',
    dependencies: { lit: '^3.3.1' },
    devDependencies: { vite: '^7.1.2' },
    steps: ['npm install @lit/context', 'npm install -D vite@8'],
  },
  {
    name: 'vite vanilla, vite 6 to 7',
    devDependencies: { vite: '^6.3.5' },
    steps: ['npm install -D vite@7', 'npm install -D prettier'],
  },
  {
    name: 'vite vanilla, vite 5 to 6',
    devDependencies: { vite: '^5.4.19' },
    steps: ['npm install -D vite@6', 'npm install -D terser'],
  },
  {
    name: 'vite 7.1.0, own esbuild 0.28.0',
    devDependencies: { vite: '7.1.0' },
    steps: ['npm install -D esbuild@0.28.0', '- esbuild', 'npm install -D esbuild@0.25.12'],
  },
  {
    name: 'vite 8.0.16, own lightningcss 1.32.0',
    devDependencies: { vite: '8.0.16' },
    steps: ['npm install -D lightningcss@1.32.0', '- lightningcss'],
  },
  {
    name: 'vite 7, sass, then sass-embedded',
    devDependencies: { vite: '^7.1.2' },
    steps: ['npm install -D sass', '- sass', 'npm install -D sass-embedded@1.100.0'],
  },
  {
    name: 'vite 7, tailwind 3 to 4',
    devDependencies: {
      vite: '^7.1.2',
      tailwindcss: '^3.4.17',
      postcss: '^8.5.6',
      autoprefixer: '^10.4.21',
    },
    steps: ['npm install -D tailwindcss@4 @tailwindcss/postcss', '- autoprefixer'],
  },
  {
    name: 'vite 7, vitest and testing-library',
    dependencies: REACT,
    devDependencies: VITE_REACT,
    steps: ['npm install -D vitest jsdom', 'npm install -D @testing-library/react'],
  },
  // Next
  {
    name: 'next 15 to 16',
    dependencies: { next: '^15.5.0', ...REACT },
    devDependencies: { ...TYPES, '@types/react': '^19.1.10', '@types/react-dom': '^19.1.7' },
    steps: ['npm install next@16', 'npm install next-themes'],
  },
  {
    name: 'next, tailwind, eslint',
    dependencies: { next: '15.5.4', ...REACT },
    devDependencies: { ...TYPES, eslint: '^9.33.0', 'eslint-config-next': '15.5.4' },
    steps: ['npm install -D tailwindcss @tailwindcss/postcss', 'npm install lucide-react'],
  },
  {
    name: 'next 14, react 18, next-auth',
    dependencies: { next: '^14.2.30', react: '^18.3.1', 'react-dom': '^18.3.1' },
    steps: ['npm install next-auth@4', 'npm install swr zod'],
  },
  {
    name: 'next, prisma 6',
    dependencies: { next: '^15.5.0', ...REACT },
    steps: [
      'npm install -D prisma@6 --ignore-scripts',
      'npm install @prisma/client@6 --ignore-scripts',
    ],
  },
  // Nest
  {
    name: 'nest, config and swagger',
    dependencies: NEST,
    steps: ['npm install @nestjs/config', 'npm install @nestjs/swagger', '- @nestjs/config'],
  },
  {
    name: 'nest, class-validator, jwt',
    dependencies: NEST,
    steps: ['npm install class-validator class-transformer', 'npm install @nestjs/jwt passport'],
  },
  {
    name: 'nest with its tools',
    dependencies: NEST,
    devDependencies: {
      '@nestjs/testing': '^11.0.1',
      '@nestjs/schematics': '^11.0.0',
      typescript: '^5.7.3',
      supertest: '^7.0.0',
      prettier: '^3.4.2',
      'source-map-support': '^0.5.21',
    },
    steps: ['npm install -D @nestjs/cli@11', 'npm install @nestjs/mapped-types'],
  },
  {
    name: 'nest 10 to 11',
    dependencies: {
      '@nestjs/common': '^10.4.0',
      '@nestjs/core': '^10.4.0',
      '@nestjs/platform-express': '^10.4.0',
      'reflect-metadata': '^0.2.2',
      rxjs: '^7.8.1',
    },
    steps: ['npm install @nestjs/common@11 @nestjs/core@11 @nestjs/platform-express@11'],
  },
  // Express and other servers
  {
    name: 'express 4 to 5',
    dependencies: EXPRESS,
    steps: ['npm install cors morgan helmet', 'npm install express@5', '- morgan'],
  },
  {
    name: 'express generator',
    dependencies: {
      'cookie-parser': '~1.4.4',
      debug: '~2.6.9',
      express: '~4.16.1',
      'http-errors': '~1.6.3',
      jade: '~1.11.0',
      morgan: '~1.9.1',
    },
    steps: ['npm install debug@4', 'npm install pug', '- jade'],
  },
  {
    name: 'express, jwt, bcrypt',
    dependencies: EXPRESS,
    steps: ['npm install jsonwebtoken', 'npm install bcrypt', 'npm install -D nodemon'],
  },
  {
    name: 'express, bcryptjs then bcrypt',
    dependencies: { ...EXPRESS, bcryptjs: '^2.4.3' },
    steps: ['npm install bcrypt@5', '- bcryptjs', 'npm install bcrypt@6'],
  },
  {
    name: 'express, mongoose 8 to latest, dotenv',
    dependencies: { ...EXPRESS, mongoose: '^8.0.0' },
    steps: ['npm install dotenv', 'npm install mongoose@latest'],
  },
  {
    name: 'express, ts, tsx',
    dependencies: EXPRESS,
    devDependencies: { ...TYPES, '@types/express': '^4.17.21' },
    steps: ['npm install -D tsx', 'npm install -D typescript@latest', 'npm install zod'],
  },
  {
    name: 'express, socket.io',
    dependencies: EXPRESS,
    steps: ['npm install socket.io', 'npm install socket.io-client', '- socket.io-client'],
  },
  {
    name: 'fastify, pino-pretty',
    dependencies: { fastify: '^5.0.0' },
    steps: ['npm install @fastify/cors', 'npm install -D pino-pretty'],
  },
  {
    name: 'koa, koa-router',
    dependencies: { koa: '^2.15.0' },
    steps: ['npm install koa-router koa-bodyparser', 'npm install koa@3'],
  },
  {
    name: 'prisma 6 to latest',
    devDependencies: { prisma: '^6.10.0' },
    dependencies: { '@prisma/client': '^6.10.0' },
    steps: ['npm install --ignore-scripts prisma@latest @prisma/client@latest'],
  },
  {
    name: 'drizzle, pg',
    dependencies: { 'drizzle-orm': '^0.44.0', pg: '^8.16.0' },
    steps: ['npm install -D drizzle-kit', 'npm install postgres'],
  },
  {
    name: 'better-sqlite3 needs its script',
    dependencies: EXPRESS,
    steps: ['npm install better-sqlite3 --ignore-scripts', 'npm install knex --ignore-scripts'],
  },
  // Tools
  {
    name: 'eslint 8 to 9',
    devDependencies: { eslint: '^8.57.0', prettier: '^3.0.0', 'eslint-config-prettier': '^9.0.0' },
    steps: ['npm install -D eslint@9 @eslint/js@9', 'npm install -D eslint-plugin-prettier'],
  },
  {
    name: 'eslint 9 to latest',
    devDependencies: { eslint: '^9.33.0', '@eslint/js': '^9.33.0' },
    steps: ['npm install -D eslint@latest @eslint/js@latest', 'npm install -D globals'],
  },
  {
    name: 'jest 29 to 30, ts-jest',
    devDependencies: { jest: '^29.7.0', typescript: '~5.8.3', '@types/jest': '^29.5.0' },
    steps: ['npm install -D ts-jest@29', 'npm install -D jest@30 --ignore-scripts'],
  },
  {
    name: 'typescript 5 to latest',
    devDependencies: { typescript: '~5.8.3', '@types/node': '^22.0.0', 'ts-node': '^10.9.2' },
    steps: ['npm install -D typescript@latest', '- ts-node'],
  },
  {
    name: 'esbuild 0.25 to 0.28',
    devDependencies: { esbuild: '^0.25.0' },
    steps: ['npm install -D esbuild@0.28.0', 'npm install -D esbuild-wasm@0.28.0', '- esbuild'],
  },
  {
    name: 'rollup, plugins',
    devDependencies: { rollup: '4.30.0' },
    steps: ['npm install -D @rollup/plugin-node-resolve', 'npm install -D rollup@4.40.0'],
  },
  {
    name: 'webpack, loaders',
    devDependencies: { webpack: '^5.90.0', 'webpack-cli': '^5.1.4' },
    steps: ['npm install -D css-loader style-loader', 'npm install -D webpack-cli@6'],
  },
  {
    name: 'tsup',
    devDependencies: { tsup: '^8.0.0', typescript: '~5.8.3' },
    steps: ['npm install -D vitest@3', 'npm install commander chalk'],
  },
  {
    name: 'cli tools, chokidar 3 to 4',
    dependencies: { chokidar: '^3.6.0', chalk: '^4.1.2', yargs: '^17.7.2' },
    steps: ['npm install chokidar@4', 'npm install chalk@5 inquirer', '- yargs'],
  },
  {
    name: 'old packages: ethjs-util, request',
    dependencies: { lodash: '^4.17.21' },
    steps: ['npm install ethjs-util@0.1.6', 'npm install request', 'npm install moment'],
  },
  {
    name: 'd3, chart.js, three',
    dependencies: { d3: '^7.9.0' },
    steps: ['npm install chart.js', 'npm install three', '- d3', 'npm install d3'],
  },
  {
    name: 'react-redux, styled-components',
    dependencies: { ...REACT, 'react-redux': '^9.0.0', '@reduxjs/toolkit': '^2.0.0' },
    steps: ['npm install styled-components', 'npm install framer-motion', '- react-redux'],
  },
  // Without COI, where the substitutes are pinned to other versions
  {
    name: 'no COI: vite 8 react, tailwind',
    tier: 'no-coi',
    dependencies: REACT,
    devDependencies: { vite: '^8.0.0', '@vitejs/plugin-react': '^6.0.0' },
    steps: ['npm install -D tailwindcss @tailwindcss/vite', 'npm install clsx', '- clsx'],
  },
  {
    name: 'no COI: vite 7 to 8',
    tier: 'no-coi',
    devDependencies: { vite: '^7.3.6' },
    steps: ['npm install -D vite@8', 'npm install -D esbuild@0.28.0'],
  },
  {
    name: 'no COI: express, bcrypt',
    tier: 'no-coi',
    dependencies: EXPRESS,
    steps: ['npm install bcrypt', 'npm install express@5'],
  },
  // A package beside its substitute, and versions that go up and back
  {
    name: 'a react one by one',
    dependencies: { react: '18.3.1', 'react-dom': '18.3.1' },
    steps: ['npm install react@19', 'npm install react-dom@19', '- react'],
  },
  {
    name: 'b lightningcss up and down',
    dependencies: { lightningcss: '1.32.0' },
    steps: ['npm install lightningcss@1.33.0', 'npm install lightningcss@1.32.0'],
  },
  {
    name: 'c esbuild down, wasm in and out',
    dependencies: { esbuild: '0.28.0' },
    steps: ['npm install esbuild@0.25.12', 'npm install esbuild-wasm@0.25.12', '- esbuild-wasm'],
  },
  {
    name: 'd bcrypt then bcryptjs',
    dependencies: { bcrypt: '6.0.0' },
    steps: ['npm install bcryptjs', '- bcrypt'],
  },
  {
    name: 'e wasm out and in',
    dependencies: { 'esbuild-wasm': '0.28.0', esbuild: '0.28.0' },
    steps: ['- esbuild-wasm', 'npm install esbuild-wasm@0.28.0'],
  },
  {
    name: 'f sass-embedded leaves',
    dependencies: { vite: '7.1.0', 'sass-embedded': '1.100.0' },
    steps: ['npm install vite@8.0.16', '- sass-embedded'],
  },
];
