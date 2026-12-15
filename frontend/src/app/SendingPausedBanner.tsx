export function SendingPausedBanner({ paused }: { paused: boolean }) {
  if (!paused) return null;
  return (
    <div role="status" className="sending-paused-banner">
      Sending is paused on this instance. Nothing is delivered, polled or emailed until an administrator turns it on.
    </div>
  );
}
