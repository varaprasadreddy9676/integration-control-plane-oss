import { useState } from 'react';
import { GITHUB_URL } from '../landing-config';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { withBasePath } from '../../../utils/base-path';

const repoName = GITHUB_URL.replace(/\/+$/, '').split('/').pop() || 'integration-control-plane';

// Mirrors the laptop and VPS quickstart in the README.
const STEPS = [
  { title: 'Start on your laptop', code: `git clone ${GITHUB_URL}.git && cd ${repoName} && docker compose up -d` },
  {
    title: 'Install on a VPS',
    code: 'curl -fsSL https://raw.githubusercontent.com/varaprasadreddy9676/integration-control-plane-oss/main/install.sh | sudo bash',
  },
  { title: 'Finish setup and test delivery', code: `Open http://localhost${withBasePath('/setup', import.meta.env.BASE_URL)}, then Examples → Simple Webhook → Send sample event` },
];

const CodeBlock = ({ code }: { code: string }) => {
  const [copied, setCopied] = useState(false);
  return (
    <pre className="qs-code">
      {code}
      <button
        type="button"
        className="qs-copy"
        onClick={async () => {
          if (await copyTextToClipboard(code)) {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
          }
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </pre>
  );
};

export default function QuickstartSection() {
  return (
    <section id="quickstart" className="pl-section">
      <div className="pl-wrap qs">
        <div className="pl-head console-margin-bottom-none">
          <h2>Run it in five minutes.</h2>
          <p className="pl-lead">
            Docker Compose starts the laptop console without an .env file. The first-run wizard creates your administrator and organization.
          </p>
          <p className="qs-needs">
            Laptop: 2 GB RAM and 10 GB free disk. VPS: Ubuntu 22.04/24.04, 2 GB RAM, 1 vCPU, 10 GB disk, and public ports 80/443. A provider web console can paste the one-line installer from a phone.
          </p>
        </div>
        <ol className="qs-steps">
          {STEPS.map((s) => (
            <li key={s.title} className="qs-step">
              <div className="console-min-width-0">
                <h3>{s.title}</h3>
                <CodeBlock code={s.code} />
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
