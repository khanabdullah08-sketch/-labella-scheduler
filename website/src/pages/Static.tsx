import type { ReactNode } from 'react';
import { Link } from '../router.tsx';
import { Cta, PageHead } from './shared.tsx';
import { CONTACT_EMAIL } from '../site.ts';

export function About() {
  return (
    <>
      <PageHead title="About Cognitive Systems" text="Helping businesses operate more intelligently through connected software, automation and AI." />
      <section className="section">
        <div className="wrap prose">
          <h2>What we believe</h2>
          <p>Owners of appointment-driven businesses should not need a technical team to understand their own operations. Software should be calm, obvious and connected.</p>
          <h2>How we work</h2>
          <ul>
            <li><b>Simple first.</b> If the front desk cannot use it on a busy evening, it is not finished.</li>
            <li><b>Connected by default.</b> A booking is entered once and used everywhere.</li>
            <li><b>Honest about status.</b> Modules are labelled live, rolling out or roadmap.</li>
          </ul>
        </div>
      </section>
      <Cta />
    </>
  );
}

const Mail = () => <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>;
const UPDATED = 'December 2026';
function Legal({ title, sections }: { title: string; sections: [string, ReactNode][] }) {
  return (
    <>
      <PageHead title={title} text={`Cognitive Systems, New Delhi, India. Last updated ${UPDATED}.`} />
      <section className="section">
        <div className="wrap prose">
          {sections.map(([h, p]) => <div key={h}><h2>{h}</h2><p>{p}</p></div>)}
        </div>
      </section>
    </>
  );
}

export const Privacy = () => <Legal title="Privacy Policy" sections={[
  ['Who we are', <>Cognitive Systems, New Delhi, India. For any privacy question, or to exercise a right below, write to <Mail />.</>],
  ['What we collect', 'Details you submit on the demo request form: name, business name, work email, phone, number of locations, category, notes, and the demo configuration you built on this website.'],
  ['The live demo', 'When you launch a tailored walkthrough, your name, business name, number of centres, WhatsApp number or email, consent and the demo configuration are sent to us straight away, so that we can contact you even if you do not finish. “Preview with Sample Spa” sends nothing. Demo settings are held in your browser session. The previews use sample bookings and send no messages. If a hosted language model is connected, text you send to Jarvis and your demo settings are sent to that service.'],
  ['Voice and narration', 'The guided tour is narrated by pre-recorded audio files that are stored on our own website. Playing them sends nothing about you to a voice service. If a recording is ever unavailable, the browser’s built-in voice reads the same fixed text. Voice input uses your browser’s own speech services, and some browsers send audio to their vendor for recognition; the microphone is used only after you press the microphone button. Only if you chat with Jarvis with the voice on, the assistant’s reply, which may include your business name, is sent through our server to a voice service (ElevenLabs) to create the audio.'],
  ['Why we use it', 'To respond to your request and prepare a demonstration. We rely on the consent you give on the form.'],
  ['Who processes it, and for how long', 'We use Netlify to host this website and run its functions, and Supabase to store demo requests. These providers process data on our behalf. Where a provider is outside India, your data may be transferred there. We keep your details for as long as we need to respond to your request and follow up, and delete them when you ask.'],
  ['Your rights', <>You may ask to access, correct or delete your data, or withdraw consent, including rights under India’s Digital Personal Data Protection Act, 2023. Write to <Mail /> and we will respond. The same address is our grievance contact.</>],
]} />;

export const Terms = () => <Legal title="Terms of Use" sections={[
  ['Scope', 'These terms cover this website and its interactive demonstration. Use of the product itself is governed by a separate customer agreement.'],
  ['Demonstration content', 'Bookings, figures, prices and alerts in the previews are sample data. They are not a quote, a forecast or a record of any business.'],
  ['Roadmap items', 'Features marked as in development or rolling out may change and are not a commitment to deliver.'],
  ['Acceptable use', 'Do not attempt to disrupt the site, submit unlawful content or use another person’s details without permission.'],
  ['Liability and law', <>The website and demonstration are provided as they are, and to the extent the law allows, Cognitive Systems is not liable for losses from relying on sample content. These terms are governed by the laws of India, and the courts at New Delhi have jurisdiction. Questions: <Mail />.</>],
]} />;

export const NotFound = () => (
  <>
    <PageHead title="Page not found" text="That page does not exist." />
    <section className="section"><div className="wrap"><Link to="/" className="btn primary">Back to home</Link></div></section>
  </>
);
