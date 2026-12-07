import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  // Same guard as scripts/build.mjs: a service_role key must never reach a website bundle.
  const key = loadEnv(mode, process.cwd(), 'VITE_').VITE_SUPABASE_ANON_KEY;
  if (key) {
    let role = '';
    try { role = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role; } catch { /* handled below */ }
    if (role !== 'anon') throw new Error('VITE_SUPABASE_ANON_KEY must be the anon (public) key, never service_role.');
  }
  return { plugins: [react()] };
});
