import tailwindcss from '@tailwindcss/vite';

export default {
  plugins: [tailwindcss()],
  build: { outDir: 'tailwind', rollupOptions: { input: 'tailwind.html' } },
};
