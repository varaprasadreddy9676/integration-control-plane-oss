import { type MouseEvent, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, Circle, Copy, Play, RotateCcw, X } from 'lucide-react';
import { copyTextToClipboard } from '../../../utils/clipboard';

const steps = [
  { title: 'Event received', result: 'Accepted', detail: 'HTTP push received order.created', kind: 'ok' },
  { title: 'Payload transformed', result: 'Mapped', detail: 'JavaScript transform mapped fields for the destination', kind: 'ok' },
  { title: 'Attempt 1', result: '503', detail: 'Destination unavailable · retry scheduled', kind: 'fail' },
  { title: 'Attempt 2', result: '503', detail: 'Destination still unavailable · retry scheduled', kind: 'fail' },
  { title: 'Attempt 3', result: '200', detail: 'Destination accepted the delivery', kind: 'ok' },
];
const delays = [400, 520, 680, 740, 760];

/** Opens the sign-in popup on a plain click; modified clicks (new tab, etc.) still follow the /login link. */
export const openOnPlainClick = (open: () => void) => (event: MouseEvent) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
  event.preventDefault();
  open();
};

export default function PublicHero({ onTryDemo }: { onTryDemo?: (event: MouseEvent) => void }) {
  const [position, setPosition] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? steps.length - 1 : 0
  );
  const [copied, setCopied] = useState(false);
  const complete = position === steps.length - 1;
  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    if (complete || reduceMotion()) return undefined;
    const timer = window.setTimeout(() => setPosition((value) => Math.min(value + 1, steps.length - 1)), delays[position] ?? 650);
    return () => window.clearTimeout(timer);
  }, [complete, position]);

  const replay = () => setPosition(reduceMotion() ? steps.length - 1 : 0);
  const command = 'curl -fsSL https://raw.githubusercontent.com/varaprasadreddy9676/integration-control-plane-oss/main/install.sh | sudo bash';
  const onCopy = async () => {
    if (await copyTextToClipboard(command)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  return <section className="pl-hero" aria-labelledby="pl-hero-title"><div className="pl-wrap pl-hero-grid">
    <div className="pl-hero-copy"><p className="pl-eyebrow">Open source · self-hosted · AGPL-3.0</p><h1 id="pl-hero-title" aria-label="Every delivery, accounted for.">Every delivery,<br />accounted for.</h1>
      <p className="pl-hero-sub">Webhooks out, APIs in, jobs on a clock — one self-hosted control plane that traces every request, retries what fails, and lets you replay it after the fix.</p>
      <div className="pl-hero-actions"><Link className="pl-primary" to="/login" onClick={onTryDemo}>Try the live demo <ArrowRight size={17} /></Link><a className="pl-secondary" href="#quickstart">Explore the quickstart <ArrowRight size={16} /></a></div>
      <div className="pl-install-label">Install on a VPS <span>·</span> copy and run</div>
      <div className="pl-install"><code>{command}</code><button type="button" onClick={onCopy} aria-label="Copy VPS install command"><Copy size={16} />{copied ? 'Copied' : 'Copy'}</button></div>
      <p className="pl-laptop-note">Or <a href="#quickstart"><code>docker compose up -d</code> on your laptop</a></p>
    </div>
    <div className="pl-hero-art"><div className="pl-trace" aria-label="Interactive sample delivery trace">
      <div className="pl-trace-head"><div><span className="pl-live-dot" /> Delivery trace <small>SIMULATED RUN</small></div><code>order.created <ArrowRight size={13} /> ERP API</code></div>
      <div className="pl-trace-body"><ol>{steps.map((step, index) => {
        const shown = position >= index;
        const Mark = !shown ? Circle : step.kind === 'fail' ? X : Check;
        return <li key={step.title} className={shown ? step.kind : 'pending'}><span className="pl-trace-mark"><Mark size={15} /></span><div><strong>{step.title}</strong><small>{step.detail}</small></div><code>{shown ? step.result : '—'}</code></li>;
      })}</ol>
        <div className="pl-trace-result"><span className={complete ? 'done' : 'waiting'}>{complete ? <Check size={15} /> : <Circle size={15} />}</span><div><strong>{complete ? 'Delivered after 3 attempts' : 'Replaying delivery'}</strong><small>Same delivery ID · both failures retained in the trace</small></div></div>
      </div>
      <div className="pl-trace-footer"><p role="status" aria-live="polite" aria-atomic="true">{complete ? 'Delivered after 3 attempts' : `Replaying delivery, step ${position + 1} of ${steps.length}`}</p><button type="button" onClick={replay} aria-label={complete ? 'Break the destination and replay trace' : 'Replay trace'}>{complete ? <><RotateCcw size={15} /> Break the destination</> : <><Play size={15} /> Replay</>}</button></div>
    </div></div>
  </div></section>;
}
