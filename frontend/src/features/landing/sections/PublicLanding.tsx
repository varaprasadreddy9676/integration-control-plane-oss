import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity, Archive, ArrowRight, Bell, CalendarClock, Check, Clock3,
  Code2, Database, GitBranch, KeyRound, Layers3, LockKeyhole, Menu, Network, RotateCcw, Shield,
  ShieldCheck, Terminal, Users, Waypoints, Webhook, X,
} from 'lucide-react';
import { GITHUB_URL } from '../landing-config';
import { LoginModal } from '../LoginModal';
import PublicHero, { openOnPlainClick } from './PublicHero';
import QuickstartSection from './QuickstartSection';

const trustUrl = `${GITHUB_URL}/blob/main/docs/compliance/TRUST.md`;
const capabilities = [
  { icon: RotateCcw, title: 'Retries and dead letters', text: 'Retry failed deliveries and replay them after the destination recovers.', wide: true },
  { icon: Code2, title: 'JavaScript transforms', text: 'Map payloads with a sandboxed script runner.' },
  { icon: Database, title: 'Lookup tables', text: 'Join incoming values to reusable reference data.' },
  { icon: Clock3, title: 'Delayed and recurring', text: 'Run deliveries on a schedule, or hold them for approval.' },
  { icon: Activity, title: 'Execution traces', text: 'Inspect request, response, attempts and timings.', wide: true },
  { icon: Bell, title: 'Alerts and daily reports', text: 'Track delivery failures, backlogs and scheduled summaries.' },
  { icon: Users, title: 'Organizations and roles', text: 'Scope integrations, credentials and access by organization.', wide: true },
  { icon: GitBranch, title: 'Version history', text: 'Compare saved revisions and restore a previous configuration.', wide: true },
];
const security = [
  { icon: LockKeyhole, title: 'Encrypted credentials', text: 'Stored with AES-256-GCM.' },
  { icon: ShieldCheck, title: 'Signed webhooks', text: 'HMAC-SHA256 signatures with a replay window.' },
  { icon: Network, title: 'SSRF protection', text: 'Blocks private and metadata IPs; redirects are checked again.' },
  { icon: Code2, title: 'Isolated scripts', text: 'Pipeline stage runner has no network and a read-only filesystem.' },
  { icon: Users, title: 'Organization isolation', text: 'Tenant boundaries are enforced in API routes.' },
  { icon: KeyRound, title: 'Revocable API tokens', text: 'Personal tokens are SHA-256 hashed and revocable.' },
  { icon: Archive, title: 'Audit trail', text: 'Administrative changes capture actors, actions and outcomes.' },
  { icon: Shield, title: 'Role-based access', text: 'Router permissions are checked against built-in roles.' },
];

function Icon({ icon: Glyph }: { icon: typeof Activity }) {
  return <Glyph aria-hidden="true" size={19} strokeWidth={1.7} />;
}

function GithubStars() {
  const [stars, setStars] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const match = GITHUB_URL.match(/github\.com\/([^/]+\/[^/]+)/);
    if (match) {
      fetch(`https://api.github.com/repos/${match[1]}`, { signal: controller.signal })
        .then((response) => response.ok ? response.json() : null)
        .then((repo: { stargazers_count?: number } | null) => {
          // A tiny count reads worse than none; show it once it means something.
          if (typeof repo?.stargazers_count === 'number' && repo.stargazers_count >= 25) setStars(repo.stargazers_count);
        })
        .catch(() => { /* The GitHub link remains useful without a star count. */ });
    }
    return () => controller.abort();
  }, []);
  return <a href={GITHUB_URL} target="_blank" rel="noreferrer">GitHub{stars === null ? '' : ` · ${stars.toLocaleString()}`}</a>;
}

function ProofStrip() {
  return <section className="pl-proof" aria-label="Project facts">
    <div className="pl-proof-grid">
      <article><strong>112 / 112</strong><span>API scenarios passed in the 2026-11-30 full-catalog run</span></article>
      <article><strong>112 / 112</strong><span>UI checks passed in that same scenario run</span></article>
      <article><strong>AGPL-3.0</strong><span>Open source and self-hosted</span></article>
      <article><strong>On your servers</strong><span>Your integration data stays in your deployment</span></article>
    </div>
    <p>Scenario checks are synthetic test coverage, not a throughput or production-capacity measurement. <a href={`${GITHUB_URL}/blob/main/docs/benchmarks/scenario-results/2026-11-30/report.md`} target="_blank" rel="noreferrer">Read the scenario report <ArrowRight size={13} /></a></p>
  </section>;
}

function DirectionTiles() {
  const directions = [
    { id: 'outbound', icon: Webhook, title: 'Outbound', text: 'Receive events, transform payloads and deliver to external services.', nodes: ['HTTP push', 'MySQL polling', 'Kafka', 'HL7 MLLP'], target: 'Any HTTP API · SMTP · WhatsApp Cloud API · Push notifications · HL7 MLLP' },
    { id: 'inbound', icon: Waypoints, title: 'Inbound', text: 'Authenticate incoming calls, apply policy and forward to an upstream API.', nodes: ['Partner app', 'Service webhook', 'Internal system'], target: 'HTTP API with API key, Basic, Bearer, OAuth 1.0a or OAuth 2.0' },
    { id: 'scheduled', icon: CalendarClock, title: 'Scheduled', text: 'Run delayed or recurring deliveries and scheduled data jobs.', nodes: ['Cron', 'Interval', 'Hold / release'], target: 'HTTP API · SQL · MongoDB · API source' },
  ];
  return <section className="pl-section" id="product">
    <div className="pl-wrap">
      <div className="pl-heading"><p className="pl-eyebrow">The integration layer</p><h2>One gateway, three directions.</h2></div>
      <div className="pl-directions">{directions.map(({ id, icon, title, text, nodes, target }) => <article className="pl-direction" key={id}>
        <div className="pl-icon"><Icon icon={icon} /></div><h3>{title}</h3><p>{text}</p>
        <div className="pl-flow" aria-label={`${title} flow`}><div>{nodes.map((node) => <span key={node}>{node}</span>)}</div><ArrowRight aria-hidden="true" size={19} /><b>{target}</b></div>
      </article>)}</div>
      <p className="pl-footnote">HL7 MLLP is one supported adapter among the available sources and destinations.</p>
    </div>
  </section>;
}

function FeatureGrid() {
  return <section className="pl-section pl-section-alt" id="features"><div className="pl-wrap">
    <div className="pl-heading"><p className="pl-eyebrow">Built to run in production</p><h2>Everything you’d otherwise build.</h2></div>
    <div className="pl-feature-grid">{capabilities.map(({ icon, title, text, wide }, i) => <article className={`pl-feature${wide ? ' pl-feature-wide' : ''}`} key={title}>
      <div className="pl-icon"><Icon icon={icon} /></div><h3>{title}</h3><p>{text}</p>
      {i === 0 && <div className="pl-mini-trace"><span><Check /> Attempt 1 <b>503</b></span><span><Check /> Attempt 2 <b>503</b></span><span className="pl-success"><Check /> Attempt 3 <b>200 · delivered</b></span></div>}
      {i === 4 && <div className="pl-mini-logs"><span>10:42:08 <b>POST /orders</b> <em>200</em></span><span>10:41:56 <b>POST /contacts</b> <em>503 · retrying</em></span><span>10:41:02 <b>Hourly sync</b> <em>complete</em></span></div>}
    </article>)}</div>
  </div></section>;
}

function McpPanel() {
  return <section className="pl-section" id="mcp"><div className="pl-wrap pl-mcp-layout">
    <div className="pl-heading"><p className="pl-eyebrow">Model Context Protocol</p><h2>Operate it from your AI agent.</h2><p className="pl-lead">Let an external MCP client inspect failures and replay deliveries through the tools enabled for its API key.</p>
      <ul className="pl-bullets"><li>API keys carry a user role and organization scope.</li><li>Configuration changes are recorded in the audit log.</li><li>The gateway does not run or host a model.</li></ul>
    </div>
    <div className="pl-terminal" aria-label="Example MCP session"><div className="pl-terminal-bar"><Terminal size={16} /> MCP session <span>connected</span></div>
      <p><i>agent</i><code>List failed deliveries from the last hour.</code></p><p><i>gateway</i><code>3 failed deliveries found. Showing IDs, integrations, and last status.</code></p>
      <p><i>agent</i><code>Read the trace for dlv_84a2, then replay it.</code></p><p><i>gateway</i><code>Trace read. Replay queued for dlv_84a2.</code></p>
      <div className="pl-terminal-status"><Check size={15} /> Operation recorded</div>
    </div>
  </div></section>;
}

function SecuritySection() {
  return <section className="pl-section pl-section-alt" id="security"><div className="pl-wrap">
    <div className="pl-heading"><p className="pl-eyebrow">Trust, in the implementation</p><h2>Security built in.</h2><p className="pl-lead">Controls you can inspect in the source, with known gaps documented alongside them.</p></div>
    <div className="pl-security-grid">{security.map((item) => <article className="pl-security" key={item.title}><div className="pl-icon"><Icon icon={item.icon} /></div><div><h3>{item.title}</h3><p>{item.text}</p></div></article>)}</div>
    <div className="pl-frameworks"><p>Controls mapped to</p>{['SOC 2', 'HIPAA', 'ISO/IEC 27001', 'GDPR', 'DPDP', 'OWASP ASVS L2'].map((label) => <span key={label}>{label}</span>)}<a href={trustUrl} target="_blank" rel="noreferrer">See what’s done and what isn’t <ArrowRight size={15} /></a></div>
  </div></section>;
}

function PublicFooter() {
  return <footer className="pl-footer"><div className="pl-wrap pl-footer-inner"><Link to="/" className="pl-brand"><Layers3 size={19} /> ICPlane</Link><nav aria-label="Footer"><Link to="/docs">Docs</Link><GithubStars /><a href={trustUrl} target="_blank" rel="noreferrer">Trust &amp; security</a><a href={`${GITHUB_URL}/blob/main/LICENSE`} target="_blank" rel="noreferrer">License</a><a href={`${GITHUB_URL}/blob/main/SECURITY.md`} target="_blank" rel="noreferrer">Report a vulnerability</a></nav><p>Your integrations, on your servers.</p></div></footer>;
}

export default function PublicLanding() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const closeLogin = useCallback(() => setLoginOpen(false), []);
  const openLogin = openOnPlainClick(() => { setMenuOpen(false); setLoginOpen(true); });
  return <div className="public-landing-v2"><header className="pl-nav"><div className="pl-wrap pl-nav-inner"><Link to="/" className="pl-brand"><Layers3 size={19} /> ICPlane</Link><nav className="pl-nav-links" aria-label="Main navigation"><a href="#product" onClick={() => setMenuOpen(false)}>Product</a><Link to="/docs" onClick={() => setMenuOpen(false)}>Docs</Link><GithubStars /><Link className="pl-signin" to="/login" onClick={openLogin}>Sign in</Link></nav><button className="pl-menu-toggle" type="button" aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'} aria-expanded={menuOpen} aria-controls="pl-mobile-menu" onClick={() => setMenuOpen((open) => !open)}>{menuOpen ? <X size={20} /> : <Menu size={20} />}</button></div>{menuOpen && <nav className="pl-mobile-menu" id="pl-mobile-menu" aria-label="Mobile navigation"><a href="#product" onClick={() => setMenuOpen(false)}>Product</a><Link to="/docs" onClick={() => setMenuOpen(false)}>Docs</Link><GithubStars /><Link to="/login" onClick={openLogin}>Sign in</Link></nav>}</header>
    <main><PublicHero onTryDemo={openLogin} /><ProofStrip /><DirectionTiles /><FeatureGrid /><McpPanel /><SecuritySection /><QuickstartSection /><PublicFooter /></main>
    <LoginModal open={loginOpen} onClose={closeLogin} />
  </div>;
}
