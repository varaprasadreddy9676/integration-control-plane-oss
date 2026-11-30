import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '../../../components/common/Icon';
import { useTheme } from '../../../hooks/useTheme';
import { LANDING_PUBLIC_MODE, GITHUB_URL } from '../landing-config';

const PUBLIC_LINKS: Array<[string, string]> = [
  ['#how-it-works', 'How it works'],
  ['#features', 'Features'],
  ['#mcp', 'MCP'],
  ['#quickstart', 'Quickstart'],
];

interface NavigationProps {
  onLoginClick: () => void;
}

export default function Navigation({ onLoginClick }: NavigationProps) {
  const { theme, toggleTheme } = useTheme();
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setScrolled(window.scrollY > 50);
    };
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  return (
    <nav
      className={`fixed top-0 left-0 right-0 z-[100] transition-all duration-300 ${LANDING_PUBLIC_MODE ? 'public-landing-nav' : ''} ${
        scrolled
          ? 'bg-[var(--bg-primary)]/80 backdrop-blur-xl border-b border-[var(--card-border)] shadow-sm'
          : 'bg-transparent border-b border-transparent'
      }`}
    >
      <div className="flex items-center justify-between px-[4vw] py-4">
        {/* Logo */}
        <div className="flex items-center gap-2">
          {LANDING_PUBLIC_MODE ? (
            <a className="public-landing-brand" href={import.meta.env.BASE_URL}>
              <img src={`${import.meta.env.BASE_URL}favicon.svg`} width="24" height="24" alt="" /> ICPlane
            </a>
          ) : (
            <>
              <span className="font-heading font-bold text-lg whitespace-nowrap landing-text-primary">Integration Gateway</span>
              <span className="hidden sm:inline ui-extracted-0214ce59e0">BETA</span>
            </>
          )}
        </div>

        {/* Nav Links */}
        <div className="flex items-center gap-3 md:gap-6">
          <div className="hidden md:flex items-center gap-6">
            {LANDING_PUBLIC_MODE &&
              PUBLIC_LINKS.map(([href, label]) => (
                <a
                  key={href}
                  href={href}
                  className="text-sm transition-colors landing-text-secondary"
                  onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--text-primary)')}
                  onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-secondary)')}
                >
                  {label}
                </a>
              ))}
            <Link
              to="/docs"
              className="text-sm transition-colors console-link-muted"
              onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--text-primary)')}
              onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-secondary)')}
            >
              Docs
            </Link>
            {LANDING_PUBLIC_MODE && (
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1.5 text-sm transition-colors landing-text-secondary"
                onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--text-primary)')}
                onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-secondary)')}
              >
                <Icon name="GithubOutlined" size="sm" />
                GitHub
              </a>
            )}
          </div>

          {/* Theme Toggle */}
          <button
            onClick={toggleTheme}
            className="theme-toggle"
            aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
          >
            {theme === 'light' ? <Icon name="MoonOutlined" size="md" /> : <Icon name="SunOutlined" size="md" />}
          </button>

          {LANDING_PUBLIC_MODE ? (
            <Link to="/login" className="btn-primary text-sm py-2 px-4 whitespace-nowrap">Sign in</Link>
          ) : (
            <button className="btn-primary text-sm py-2 px-4 whitespace-nowrap" onClick={onLoginClick}>Sign in</button>
          )}
        </div>
      </div>
    </nav>
  );
}
