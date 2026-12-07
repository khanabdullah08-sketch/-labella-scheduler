/* Speech output: the neural voice first, then the browser's own. Every function is a safe no-op without support. */
import { pickVoice } from './pickVoice.ts';

/* netlify/functions/jarvis-speak.js holds the ElevenLabs key. Override with your own server if wanted:
   POST { text } -> audio bytes, or JSON { audioUrl }. Never put a provider key in a VITE_ variable. */
const NEURAL: string = import.meta.env?.VITE_JARVIS_VOICE_ENDPOINT || '/api/jarvis-speak';

export const canSpeak = () => typeof window !== 'undefined' && (typeof Audio !== 'undefined' || 'speechSynthesis' in window);

let voices: Promise<SpeechSynthesisVoice[]> | null = null;
let loaded: SpeechSynthesisVoice[] = [];

/** Call early: browsers load voices lazily and would otherwise use a default one for the first reply. */
export function loadVoices(): Promise<SpeechSynthesisVoice[]> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return Promise.resolve([]);
  const synth = window.speechSynthesis;
  const read = () => (loaded = synth.getVoices());
  if (read().length) return Promise.resolve(loaded);
  return (voices ??= new Promise(resolve => {
    const done = () => { if (!read().length) voices = null; resolve(loaded); };
    synth.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 2000); // some browsers never fire the event
  }));
}

let turn = 0; // a newer reply or a mute cancels anything still loading
let audio: HTMLAudioElement | null = null; // one element for the session: iOS only lets a tapped element play later
let unlocked = false;
const cache = new Map<string, string>(); // line -> audio URL, so a repeat costs no credits
const pending = new Map<string, Promise<string | null>>();

const player = () => (audio ??= new Audio());

let paused = false;
let waiting: (() => void)[] = []; // lines that arrived while paused

export function pauseSpeaking() {
  paused = true;
  audio?.pause();
  if (typeof window !== 'undefined') window.speechSynthesis?.pause?.();
}
export function resumeSpeaking() {
  if (!paused) return;
  paused = false;
  if (audio && audio.currentTime > 0 && !audio.ended) audio.play()?.catch(() => {});
  if (typeof window !== 'undefined') window.speechSynthesis?.resume?.();
  waiting.splice(0).forEach(go => go());
}
/** Fetch a line ahead of time so the next clip starts without a gap. */
export const prefetch = (text: string) => { void fetchLine(text); };

function silence() {
  paused = false;
  waiting.splice(0).forEach(go => go());
  audio?.pause();
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
}

async function request(text: string): Promise<string | null> {
  try {
    const res = await fetch(NEURAL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(9000) });
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok) return null;
    const url = type.startsWith('audio/') ? URL.createObjectURL(await res.blob())
      : type.includes('json') ? String((await res.json()).audioUrl || '') : ''; // an HTML page is not audio
    if (url) cache.set(text, url);
    return url || null;
  } catch { return null; }
}

function fetchLine(text: string): Promise<string | null> {
  const hit = cache.get(text);
  if (hit) return Promise.resolve(hit);
  let job = pending.get(text);
  if (!job) pending.set(text, (job = request(text).finally(() => pending.delete(text))));
  return job;
}

async function playNeural(text: string, mine: number, onState: (speaking: boolean) => void, done: () => void): Promise<boolean> {
  if (typeof Audio === 'undefined') return false;
  const url = await fetchLine(text); // kept in the cache even if the visitor has already moved on
  if (paused) await new Promise<void>(go => waiting.push(go));
  if (mine !== turn) return true;
  if (!url) return false;
  const a = player();
  a.onplaying = () => onState(true);
  a.onpause = () => onState(false);
  a.onended = a.onerror = () => { onState(false); if (mine === turn) done(); };
  a.src = url;
  try { await a.play(); return true; }
  catch { return mine !== turn; } // interrupted by a newer line, otherwise blocked: use the browser voice
}

function playBrowser(text: string, onState: (speaking: boolean) => void, done: () => void) {
  const u = new SpeechSynthesisUtterance(text);
  const voice = pickVoice(loaded);
  if (voice) u.voice = voice;
  u.lang = voice?.lang ?? 'en-GB';
  u.pitch = 0.92;
  u.rate = 0.96;
  u.onstart = () => onState(true);
  u.onend = u.onerror = () => { onState(false); done(); };
  window.speechSynthesis.speak(u);
}

/** onDone fires when this line finishes by itself, not when something newer replaces it. */
export async function speak(text: string, onState: (speaking: boolean) => void, onDone: () => void = () => {}) {
  const mine = ++turn;
  silence();
  onState(false);
  const done = () => { if (mine === turn) onDone(); };
  if (await playNeural(text, mine, onState, done)) return;
  if (mine !== turn || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  if (!loaded.length) await loadVoices(); // no await once loaded, which keeps the click gesture on iOS
  if (mine === turn) playBrowser(text, onState, done);
}
const SILENT = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQQAAAAAAAAA';

/** Call directly inside a click or tap, so that speech and audio may play later in Safari and iOS. */
export function unlockSpeech() {
  if (unlocked || typeof window === 'undefined') return;
  unlocked = true;
  if (typeof Audio !== 'undefined') {
    const a = player();
    a.src = SILENT;
    a.play()?.catch(() => {});
  }
  if ('speechSynthesis' in window) {
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    window.speechSynthesis.speak(u);
  }
}
export const stopSpeaking = () => { turn++; silence(); };

interface Recognition {
  lang: string; interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void;
}
type RecognitionCtor = new () => Recognition;
export const recognitionCtor = (): RecognitionCtor | undefined => {
  if (typeof window === 'undefined') return undefined;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};
export type { Recognition };
