import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Theme as AstryxTheme } from '@astryxdesign/core/theme';
import { THEME_PACKS } from '../../design-system/theme/packs';
import { ThemeProvider, useTheme } from '../../hooks/useTheme';
import Navigation from './sections/Navigation';
import PublicHero from './sections/PublicHero';
import HowItWorksSection from './sections/HowItWorksSection';
import CapabilitiesSection from './sections/CapabilitiesSection';
import ProductSplit from './sections/ProductSplit';
import { DeliveryLogVisual, TenancyVisual } from './sections/ProductVisuals';
import McpSection from './sections/McpSection';
import NumbersSection from './sections/NumbersSection';
import CompareSection from './sections/CompareSection';
import QuickstartSection from './sections/QuickstartSection';
import FaqSection from './sections/FaqSection';
import FooterSection from './sections/FooterSection';
import './landing.css';
import './sections/public.css';

gsap.registerPlugin(ScrollTrigger);

function LandingPageContent() {
  const navigate = useNavigate();
  const openLogin = () => navigate('/login');
  // A direct hash URL can arrive before this lazy route has mounted.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <section className="landing-page public-landing relative">
      <Navigation onLoginClick={openLogin} />
      <main className="relative">
        <PublicHero />
        <HowItWorksSection />
        <CapabilitiesSection />
        <ProductSplit
          id="observability"
          title="When something breaks, the answer is one click away."
          lead="Every run keeps its full story: what came in, which rules matched, what was sent, what came back, and how long each step took."
          points={[
            { strong: 'Traces per run.', rest: 'Step by step, with payloads, responses and timings.' },
            { strong: 'Source events attached.', rest: 'See the event that triggered a delivery without leaving it.' },
            { strong: 'Replay after a fix.', rest: 'Send failed deliveries again once the destination recovers.' },
          ]}
          visual={<DeliveryLogVisual />}
        />
        <McpSection />
        <NumbersSection />
        <ProductSplit
          id="multi-tenant"
          flipped
          title="Built for platforms with many customers."
          lead="Run one installation for every customer, team or region, each with its own integrations, credentials and people."
          points={[
            { strong: 'Isolated by organization.', rest: 'Data, credentials and configuration never cross over.' },
            { strong: 'Nested organizations.', rest: 'Model parent companies, branches and regions.' },
            { strong: 'Roles that fit.', rest: 'Seven built-in roles, from viewer to super admin.' },
          ]}
          visual={<TenancyVisual />}
        />
        <CompareSection />
        <QuickstartSection />
        <FaqSection />
        <FooterSection onLoginClick={openLogin} />
      </main>
    </section>
  );
}

function ThemedPublicLanding() {
  const { theme } = useTheme();
  return (
    <AstryxTheme theme={THEME_PACKS.cobalt.theme} mode={theme}>
      <LandingPageContent />
    </AstryxTheme>
  );
}

export function LandingPage() {
  return (
    <ThemeProvider preferSystemTheme>
      <ThemedPublicLanding />
    </ThemeProvider>
  );
}
