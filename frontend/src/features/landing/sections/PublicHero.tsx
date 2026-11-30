import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Activity, ArrowDown, ArrowRight, Braces, Check, Circle, Download, Play, Send, X } from 'lucide-react';

const sample = [
  { name: 'Event received', result: 'Accepted', time: '0 ms', icon: Download, detail: 'The storefront submitted an order event.', payload: { event: 'order.created', orderId: 'ORD-4821', items: 3 } },
  { name: 'Payload transformed', result: 'Mapped', time: '24 ms', icon: Braces, detail: 'The gateway mapped the event to the destination schema.', payload: { external_order_id: 'ORD-4821', item_count: 3 } },
  { name: 'Attempt 1', result: '503', time: '318 ms', icon: Send, detail: 'The destination was unavailable. ICPlane scheduled a retry.', payload: { status: 503, message: 'Service Unavailable' }, failed: true },
  { name: 'Attempt 2', result: '503', time: '296 ms', icon: Send, detail: 'The destination was still unavailable. The retry kept the original delivery ID.', payload: { status: 503, message: 'Service Unavailable' }, failed: true },
  { name: 'Attempt 3', result: '200', time: '184 ms', icon: Send, detail: 'The destination accepted the delivery. Both failures remain in the trace.', payload: { status: 200, orderId: 'ORD-4821', accepted: true } },
];

const revealDelay = [420, 540, 710, 760];
const last = sample.length - 1;

export default function PublicHero() {
  const [position, setPosition] = useState(last);
  const [selection, setSelection] = useState<number | null>(2);
  const inspector = useRef<HTMLElement>(null);
  const isRunning = position < last;
  const complete = position === last;
  const selected = selection ?? position;
  const step = sample[selected];

  useEffect(() => {
    if (!isRunning) return;
    const timer = window.setTimeout(() => setPosition(position + 1), revealDelay[position]);
    return () => window.clearTimeout(timer);
  }, [isRunning, position]);

  function run() {
    setSelection(null);
    setPosition(window.matchMedia('(prefers-reduced-motion: reduce)').matches ? last : 0);
  }

  return (
    <section className="replay-hero" aria-labelledby="replay-title">
      <header className="replay-intro">
        <p className="replay-kicker"><Activity size="1rem" aria-hidden="true" /> Open-source integration gateway</p>
        <h1 id="replay-title">Integration Control Plane</h1>
        <p className="replay-promise">Find the failed request. Recover the delivery.</p>
        <p className="replay-lead">Connect webhooks, APIs, and scheduled jobs. Inspect what went wrong and retry without losing the original delivery history.</p>
        <nav className="replay-actions" aria-label="Get started">
          <Button
            variant="primary"
            label="Replay sample delivery"
            icon={<Play size="1em" aria-hidden="true" />}
            isLoading={isRunning}
            onClick={run}
          />
          <Button variant="ghost" label="Self-host ICPlane" href="#quickstart" icon={<ArrowDown size="1em" aria-hidden="true" />} />
        </nav>
      </header>

      <section className="replay-instrument" aria-labelledby="replay-trace-title">
        <header className="replay-toolbar">
          <h2 id="replay-trace-title">Delivery trace</h2>
          <p className="replay-flow"><code>order.created</code><ArrowRight size="0.9em" aria-hidden="true" /> ERP</p>
          <p className="replay-fixture">Simulated run</p>
        </header>
        <section className="replay-outcome" aria-label="Delivery outcome">
          <p><strong data-tone={position >= 2 ? 'failed' : 'pending'}>{position >= 2 ? '503' : '\u2014'}</strong><small>{position >= 2 ? 'Destination unavailable' : 'Awaiting response'}</small></p>
          <p className="replay-bridge"><small>Same delivery</small><ArrowRight size="1.25em" aria-hidden="true" /></p>
          <p><strong data-tone={complete ? 'accepted' : 'pending'}>{complete ? '200' : '\u2014'}</strong><small>{complete ? 'Delivered on retry' : 'Delivery pending'}</small></p>
        </section>
        <section className="replay-body" aria-label="Sample steps and inspection">
          <ol className="replay-steps" aria-label="Delivery steps">
            {sample.map(({ name, result, time, icon: StepIcon, failed }, index) => {
              const revealed = position >= index;
              const ResultIcon = !revealed ? Circle : failed ? X : Check;
              return (
                <li key={name} className="replay-row" data-selected={selected === index}>
                  <button
                    type="button"
                    className="replay-step"
                    aria-pressed={selected === index}
                    aria-controls="replay-inspector"
                    disabled={!revealed}
                    onClick={() => {
                      setSelection(index);
                      if (window.matchMedia('(max-width: 47.99rem)').matches) {
                        window.requestAnimationFrame(() => inspector.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' }));
                      }
                    }}
                  >
                    <StepIcon className="replay-step-icon" size="1em" aria-hidden="true" />
                    <strong>{name}</strong>
                    <code className="replay-time">{revealed ? time : '\u2014'}</code>
                    <small className="replay-result" data-failed={Boolean(revealed && failed)}>
                      <ResultIcon size="1em" aria-hidden="true" /> {revealed ? result : 'Pending'}
                    </small>
                  </button>
                </li>
              );
            })}
          </ol>
          <aside ref={inspector} id="replay-inspector" className="replay-inspector" aria-label="Step details">
            <header className="replay-inspector-head">
              <p>{selected < 2 ? 'Payload' : 'Response'}</p>
              <h3>{step.name}</h3>
            </header>
            <p className="replay-explanation">{step.detail}</p>
            <pre><code>{JSON.stringify(step.payload, null, 2)}</code></pre>
          </aside>
        </section>
        <footer className="replay-footer">
          <p role="status" aria-label="Sample delivery status">{complete ? 'Delivered after 3 attempts' : 'Replaying delivery'}</p>
          <code>Delivery ID: dlv_sample_4821</code>
        </footer>
      </section>
    </section>
  );
}
