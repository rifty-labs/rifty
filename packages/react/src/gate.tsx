import { type SandboxSupportOptions, checkSandboxSupport } from '@riftydev/workbench';
import { type ReactNode, useEffect, useState } from 'react';

export interface CapabilitiesGateProps
  extends Pick<SandboxSupportOptions, 'probeBaseUrl' | 'persistence'> {
  children: ReactNode;
  fallback: ReactNode;
}

export function CapabilitiesGate({
  probeBaseUrl,
  persistence,
  children,
  fallback,
}: CapabilitiesGateProps) {
  if (typeof document === 'undefined')
    throw new Error('Mount CapabilitiesGate in a browser, with SSR disabled.');
  const base = String(probeBaseUrl);
  const [result, setResult] = useState<{
    base: string;
    persistence: typeof persistence;
    supported: boolean;
  }>();
  useEffect(() => {
    let disposed = false;
    setResult(undefined);
    async function check() {
      await Promise.resolve();
      if (disposed) return;
      const supported = await checkSandboxSupport({ probeBaseUrl: base, persistence }).then(
        (report) => report.modes.coi.conclusion === 'supported',
        () => false,
      );
      if (!disposed) setResult({ base, persistence, supported });
    }
    void check();
    return () => {
      disposed = true;
    };
  }, [base, persistence]);
  if (!result || result.base !== base || result.persistence !== persistence) return null;
  return <>{result.supported ? children : fallback}</>;
}
