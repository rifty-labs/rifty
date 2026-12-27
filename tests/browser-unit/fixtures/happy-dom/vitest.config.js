import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // A slow test gets a line of its own: that is timing.
  test: { environment: 'happy-dom', globals: true, slowTestThreshold: 1e9 },
});
