// The registry subpath exposes handlers. HTTP also needs the identity of each bind.
export type PortHandler = (request: Request) => Promise<Response> | Response;
export type PortRegistrationOwner = symbol;

export interface PortRegistration {
  readonly handler: PortHandler;
  readonly owner?: PortRegistrationOwner;
  /** Ends its service to the project's other realms. */
  readonly stop?: () => void;
}

export const registrations = new Map<number, PortRegistration>();

// Preview bridges dispatch HTTP but cannot establish same-realm readiness.
export const kPreviewBridge = Symbol('previewBridge');

export function localServer(port: number): PortRegistration | undefined {
  const entry = registrations.get(port);
  return entry && !(kPreviewBridge in entry.handler) ? entry : undefined;
}
