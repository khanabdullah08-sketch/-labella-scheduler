/* Speech output: an optional neural voice first, then the browser's own. Every function is a safe no-op without support. */
import { pickVoice } from './pickVoice.ts';

/* Your own server, which holds any provider API key. POST { text } -> audio bytes, or JSON { audioUrl }.
   Never put a provider key in a VITE_ variable: those are published to every visitor. */
const NEURAL = import.meta.env.VITE_JARVIS_VOICE_ENDPOINT as string | undefined;

export const canSpeak = () => typeof window !== 'undefined' && (!!NEURAL || 'speechSynthesis' in window);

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
let audio: HTMLAudioElement | null = null;

function silence() {
  audio?.pause();
  audio = null;
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
}

async function playNeural(text: string, mine: number, onState: (speaking: boolean) => void): Promise<boolean> {
  try {
    const res = await fetch(NEURAL!, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(5000) });
    if (!res.ok) return false;
    const json = res.headers.get('content-type')?.includes('json');
    const url = json ? String((await res.json()).audioUrl || '') : URL.createObjectURL(await res.blob());
    if (!url) return false;
    if (mine !== turn) return true;
    const a = (audio = new Audio(url));
    a.onplaying = () => onState(true);
    a.onpause = a.onended = a.onerror = () => { onState(false); if (url.startsWith('blob:')) URL.revokeObjectURL(url); };
    await a.play();
    return true;
  } catch { return false; }
}

function playBrowser(text: string, onState: (speaking: boolean) => void) {
  const u = new SpeechSynthesisUtterance(text);
  const voice = pickVoice(loaded);
  if (voice) u.voice = voice;
  u.lang = voice?.lang ?? 'en-GB';
  u.pitch = 0.92;
  u.rate = 0.96;
  u.onstart = () => onState(true);
  u.onend = u.onerror = () => onState(false);
  window.speechSynthesis.speak(u);
}

export async function speak(text: string, onState: (speaking: boolean) => void) {
  const mine = ++turn;
  silence();
  onState(false);
  if (NEURAL && (await playNeural(text, mine, onState))) return;
  if (mine !== turn || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  if (!loaded.length) await loadVoices(); // no await once loaded, which keeps the click gesture on iOS
  if (mine === turn) playBrowser(text, onState);
}
/** Call directly inside a click or tap: a silent utterance lets later speech play in Safari and iOS. */
export function unlockSpeech() {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  window.speechSynthesis.speak(u);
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
