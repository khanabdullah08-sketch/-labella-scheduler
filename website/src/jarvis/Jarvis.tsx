import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useDemo } from '../demo/DemoTenantContext.tsx';
import { useRouter, scrollToId } from '../router.tsx';
import { ask } from './llm.ts';
import { canSpeak, loadVoices, recognitionCtor, speak, stopSpeaking, unlockSpeech, type Recognition } from './voice.ts';

export const STARTERS: [string, string][] = [
  ['Customise for my Spa / Salon', 'Customise for my spa'],
  ['Simulate a 3-branch chain', 'Simulate a 3-branch chain'],
  ['Test WhatsApp AI booking', 'Test WhatsApp AI booking'],
  ['Show owner revenue dashboard', 'Show owner revenue dashboard'],
];
interface Msg { who: 'you' | 'jarvis'; text: string }
interface Api {
  log: Msg[]; send: (text: string) => void; muted: boolean; toggleMute: () => void;
  announce: (reply: string) => void;
  speaking: boolean; listening: boolean; listen: () => void; canListen: boolean; hasVoice: boolean; notice: string;
}
const Ctx = createContext<Api | null>(null);

export function JarvisProvider({ children }: { children: ReactNode }) {
  const demo = useDemo();
  const { path, navigate } = useRouter();
  const [log, setLog] = useState<Msg[]>([{ who: 'jarvis', text: 'Good day. I am Jarvis. Tell me about your business and I shall tailor this demonstration to it.' }]);
  const [muted, setMuted] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [listening, setListening] = useState(false);
  const [notice, setNotice] = useState('');
  const [support, setSupport] = useState({ voice: true, mic: false });
  const rec = useRef<Recognition | null>(null);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const live = useRef({ demo, path });
  live.current = { demo, path };

  useEffect(() => {
    setSupport({ voice: canSpeak(), mic: !!recognitionCtor() });
    loadVoices();
    return () => { stopSpeaking(); rec.current?.stop(); };
  }, []);

  /* say something in Jarvis's voice: after a command, or when a preview changes the schedule */
  const announce = (reply: string) => {
    setLog(l => [...l.slice(-30), { who: 'jarvis', text: reply }]);
    if (!mutedRef.current) speak(reply, setSpeaking);
  };

  const send = async (text: string) => {
    if (!text.trim()) return;
    unlockSpeech(); // still inside the click here
    setLog(l => [...l, { who: 'you', text: text.trim() }]);
    const r = await ask(text, live.current.demo.profile);
    const d = live.current.demo;
    if (r.patch) d.update(r.patch);
    if (r.view) d.setView(r.view);
    announce(r.reply);
    if (r.go) navigate(r.go);
    else if (r.section) live.current.path === '/explore' ? scrollToId(r.section) : navigate('/explore#' + r.section);
  };

  const listen = () => {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    unlockSpeech();
    if (listening) { rec.current?.stop(); return; }
    stopSpeaking(); setNotice('');
    const r = new Ctor();
    rec.current = r;
    r.lang = 'en-IN'; r.interimResults = false;
    r.onresult = e => send(e.results[0][0].transcript);
    r.onerror = e => setNotice(e.error === 'not-allowed' ? 'Microphone access is blocked. You are welcome to type instead.' : 'I am afraid I did not catch that. Please try again, or type.');
    r.onend = () => setListening(false);
    try { r.start(); setListening(true); } catch { setNotice('Voice input is unavailable here. Please type instead.'); }
  };

  const toggleMute = () => { unlockSpeech(); if (!muted) { stopSpeaking(); setSpeaking(false); } setMuted(!muted); };

  return (
    <Ctx.Provider value={{ log, send, announce, muted, toggleMute, speaking, listening, listen, canListen: support.mic, hasVoice: support.voice, notice }}>
      {children}
    </Ctx.Provider>
  );
}
export const useJarvis = () => useContext(Ctx)!;

function Wave({ on }: { on: boolean }) {
  return <span className={'wave' + (on ? ' on' : '')} aria-hidden="true"><i /><i /><i /><i /><i /></span>;
}

function VoiceToggle() {
  const j = useJarvis();
  if (!j.hasVoice) return <span className="muted-note">Text only in this browser</span>;
  return (
    <button type="button" className="voice-toggle" onClick={j.toggleMute} aria-pressed={!j.muted}>
      {j.muted ? 'Speak replies' : 'Mute voice'}
    </button>
  );
}

function CommandInput({ placeholder }: { placeholder: string }) {
  const j = useJarvis();
  const [text, setText] = useState('');
  return (
    <form className="command" onSubmit={e => { e.preventDefault(); j.send(text); setText(''); }}>
      <input value={text} onChange={e => setText(e.target.value)} placeholder={placeholder} aria-label="Message Jarvis" maxLength={400} />
      {j.canListen && (
        <button type="button" className={'mic' + (j.listening ? ' live' : '')} onClick={j.listen} aria-label={j.listening ? 'Stop listening' : 'Speak to Jarvis'}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
        </button>
      )}
      <button type="submit" className="btn primary">Send</button>
    </form>
  );
}

function Pills() {
  const j = useJarvis();
  return <div className="pills">{STARTERS.map(([label, cmd]) => <button type="button" key={label} onClick={() => j.send(cmd)}>{label}</button>)}</div>;
}

export function HeroBar() {
  const j = useJarvis();
  const lastReply = [...j.log].reverse().find(m => m.who === 'jarvis')!;
  return (
    <div className="console">
      <div className="console-head">
        <span className="dot" /> <strong>Jarvis</strong> <span className="muted-note">live demo guide</span>
        <Wave on={j.speaking || j.listening} />
        <VoiceToggle />
      </div>
      <p className="console-reply" aria-live="polite">{lastReply.text}</p>
      <CommandInput placeholder="I run a 2-branch spa in Delhi called Aura, open 10 AM to 9 PM" />
      {j.notice && <p className="muted-note">{j.notice}</p>}
      <Pills />
    </div>
  );
}

export function Dock() {
  const j = useJarvis();
  const [open, setOpen] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open && end.current) end.current.scrollTop = end.current.scrollHeight; }, [j.log, open]);
  return (
    <div className="dock">
      {open && (
        <div className="dock-panel" role="dialog" aria-label="Jarvis" onKeyDown={e => e.key === 'Escape' && setOpen(false)}>
          <div className="console-head">
            <span className="dot" /> <strong>Jarvis</strong> <Wave on={j.speaking || j.listening} />
            <VoiceToggle />
            <button type="button" className="close" onClick={() => setOpen(false)} aria-label="Close Jarvis">×</button>
          </div>
          <div className="dock-log" ref={end} aria-live="polite">
            {j.log.map((m, i) => <p key={i} className={m.who}>{m.text}</p>)}
          </div>
          {j.notice && <p className="muted-note">{j.notice}</p>}
          <Pills />
          <CommandInput placeholder="Type your request" />
        </div>
      )}
      <button type="button" className="dock-button" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="dot" /> {open ? 'Hide Jarvis' : 'Ask Jarvis'}
      </button>
    </div>
  );
}
