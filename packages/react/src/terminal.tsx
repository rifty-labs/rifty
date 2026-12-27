import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { useProject } from './provider.tsx';

export interface RiftyTerminalProps {
  'aria-label'?: string;
  className?: string;
  style?: CSSProperties;
}

export function RiftyTerminal({
  'aria-label': label = 'Terminal',
  className,
  style,
}: RiftyTerminalProps) {
  const { run, output } = useProject() ?? {};
  const host = useRef<HTMLElement>(null);
  const [failure, setFailure] = useState<{ error: unknown }>();
  useEffect(() => {
    if (!run || !output) return;
    let disposed = false;
    let detach: (() => void) | undefined;
    function fail(error: unknown) {
      if (!disposed) setFailure({ error });
    }
    void import('./terminal-view.ts')
      .then(({ mountTerminal }) => {
        if (!disposed && host.current) detach = mountTerminal(host.current, run, output, fail);
      })
      .catch(fail);
    return () => {
      disposed = true;
      detach?.();
    };
  }, [run, output]);
  if (!run) return null;
  if (failure) throw failure.error;
  return <section ref={host} aria-label={label} className={className} style={style} />;
}
