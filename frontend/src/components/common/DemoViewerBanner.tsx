import { useAuth } from '../../app/auth-context';

export function DemoViewerBanner() {
  const { user } = useAuth();
  if (user?.role !== 'VIEWER' || user.isDemo !== true) return null;
  return (
    <p className="demo-strip" role="status">
      <span>You're exploring a read-only demo.</span>
      <a href="/#quickstart">Install your own in 10 minutes →</a>
    </p>
  );
}
