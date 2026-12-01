import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { withBasePath } from '../../../utils/base-path';

const commands = {
  laptop: 'docker compose up -d',
  vps: 'curl -fsSL https://raw.githubusercontent.com/varaprasadreddy9676/integration-control-plane-oss/main/install.sh | sudo bash',
};
type InstallTab = keyof typeof commands;

export default function QuickstartSection() {
  const [tab, setTab] = useState<InstallTab>('laptop');
  const [copied, setCopied] = useState(false);
  const setupUrl = withBasePath('/setup', import.meta.env.BASE_URL);
  const steps = [
    { title: 'Start the gateway', detail: tab === 'laptop' ? 'From the project directory, run:' : 'On a VPS with 2 GB RAM, 1 vCPU, 10 GB disk, and ports 80/443 open, run:' },
    { title: 'Open setup', detail: tab === 'laptop' ? `Visit http://localhost${setupUrl} and finish the first-run wizard.` : 'Open the HTTPS address printed by the installer and finish the first-run wizard.' },
    { title: 'Send a sample event', detail: 'Open Examples, install Simple Webhook, and send its sample event. Confirm the result reads SUCCESS.' },
  ];

  return <section id="quickstart" className="pl-section pl-quickstart"><div className="pl-wrap">
    <div className="pl-heading"><p className="pl-eyebrow">Get started</p><h2>Run it on your terms.</h2><p className="pl-lead">Choose a local Docker setup or install it on a small VPS. No host .env file is needed for the laptop setup.</p></div>
    <div className="pl-qs-panel">
      <div className="pl-qs-tabs" role="tablist" aria-label="Install target">
        <button type="button" role="tab" id="qs-laptop-tab" aria-selected={tab === 'laptop'} aria-controls="qs-panel" onClick={() => { setTab('laptop'); setCopied(false); }}>Laptop</button>
        <button type="button" role="tab" id="qs-vps-tab" aria-selected={tab === 'vps'} aria-controls="qs-panel" onClick={() => { setTab('vps'); setCopied(false); }}>VPS</button>
      </div>
      <div role="tabpanel" id="qs-panel" aria-labelledby={`qs-${tab}-tab`}>
        <div className="pl-qs-command"><code>{commands[tab]}</code><button type="button" aria-label={`Copy ${tab} command`} onClick={async () => {
          if (await copyTextToClipboard(commands[tab])) { setCopied(true); window.setTimeout(() => setCopied(false), 1600); }
        }}><Copy size={16} />{copied ? 'Copied' : 'Copy'}</button></div>
        <ol className="pl-qs-steps">{steps.map((step, index) => <li key={step.title}><span>{index + 1}</span><div><h3>{step.title}</h3><p>{step.detail}</p></div></li>)}</ol>
        <p className="pl-qs-success"><Check size={16} /> Sample event result: SUCCESS</p>
      </div>
    </div>
    <p className="pl-qs-requirements">Laptop: 2 GB RAM and 10 GB free disk. VPS: Ubuntu 22.04/24.04, 2 GB RAM, 1 vCPU and 10 GB free disk.</p>
  </div></section>;
}
