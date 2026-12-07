import { Link } from '../router.tsx';
import { Cta, PageHead } from './shared.tsx';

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

function Legal({ title, sections }: { title: string; sections: [string, string][] }) {
  return (
    <>
      <PageHead title={title} text="Cognitive Systems" />
      <section className="section">
        <div className="wrap prose">
          <p className="draft" role="note"><b>DRAFT — requires legal review before launch.</b> This text is a working outline, not a final or binding document. Items in [brackets] must be completed.</p>
          {sections.map(([h, p]) => <div key={h}><h2>{h}</h2><p>{p}</p></div>)}
        </div>
      </section>
    </>
  );
}

export const Privacy = () => <Legal title="Privacy Policy" sections={[
  ['Who we are', '[Registered legal entity, address and privacy contact email.]'],
  ['What we collect', 'Details you submit on the demo request form: name, business name, work email, phone, number of locations, category, notes, and the demo configuration you built on this website.'],
  ['The live demo', 'When you launch a tailored walkthrough, your name, business name, number of centres, WhatsApp number or email, consent and the demo configuration are sent to us straight away, so that we can contact you even if you do not finish. “Preview with Sample Spa” sends nothing. Demo settings are held in your browser session. The previews use sample bookings and send no messages. If a hosted language model is connected, text you send to Jarvis and your demo settings are sent to that service.'],
  ['Voice features', 'Voice input and speech use your browser’s own speech services. Some browsers send audio to their vendor for recognition. Jarvis’s spoken lines, which may include your business name, are sent through our server to a voice service (ElevenLabs) to create the audio. The microphone is used only after you press the microphone button.'],
  ['Why we use it', 'To respond to your request and prepare a demonstration. We rely on the consent you give on the form.'],
  ['Retention and sharing', '[Retention period, processors such as hosting and database providers, and any cross-border transfer.]'],
  ['Your rights', 'You may ask to access, correct or delete your data, or withdraw consent, including rights under India’s Digital Personal Data Protection Act, 2023. [Contact route and grievance officer.]'],
]} />;

export const Terms = () => <Legal title="Terms of Use" sections={[
  ['Scope', 'These terms cover this website and its interactive demonstration. Use of the product itself is governed by a separate customer agreement.'],
  ['Demonstration content', 'Bookings, figures, prices and alerts in the previews are sample data. They are not a quote, a forecast or a record of any business.'],
  ['Roadmap items', 'Features marked as in development or rolling out may change and are not a commitment to deliver.'],
  ['Acceptable use', 'Do not attempt to disrupt the site, submit unlawful content or use another person’s details without permission.'],
  ['Liability and law', '[Limitation of liability, governing law and jurisdiction.]'],
]} />;

export const NotFound = () => (
  <>
    <PageHead title="Page not found" text="That page does not exist." />
    <section className="section"><div className="wrap"><Link to="/" className="btn primary">Back to home</Link></div></section>
  </>
);
