import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  if (loadEnv(mode, process.cwd(), 'VITE_').VITE_ELEVENLABS_API_KEY)
    throw new Error('Remove VITE_ELEVENLABS_API_KEY: keep the key on your server and set VITE_JARVIS_VOICE_ENDPOINT instead.');
  if (loadEnv(mode, process.cwd(), 'VITE_').VITE_CRM_ADMIN_PIN)
    throw new Error('Remove VITE_CRM_ADMIN_PIN: anything prefixed VITE_ is published to every visitor. Set CRM_ADMIN_PIN (no prefix) in Netlify instead.');
  // Same guard as scripts/build.mjs: a service_role key must never reach a website bundle.
  const key = loadEnv(mode, process.cwd(), 'VITE_').VITE_SUPABASE_ANON_KEY;
  if (key) {
    let role = '';
    try { role = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role; } catch { /* handled below */ }
    if (role !== 'anon') throw new Error('VITE_SUPABASE_ANON_KEY must be the anon (public) key, never service_role.');
  }
  return { plugins: [react()] };
});
