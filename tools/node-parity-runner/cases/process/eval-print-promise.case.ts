import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

const print = (label: string, source: string): NodeCliEvalInvocation => ({
  label,
  nodeArgv: ['-p', source],
});

/** `node -p` of a promise, a Proxy of one: no guest code runs. */
const sequential: readonly NodeCliEvalInvocation[] = [
  print('revoked', 'const { proxy, revoke } = Proxy.revocable({}, {}); revoke(); proxy'),
  print('proxy-of-promise', 'new Proxy(new Proxy(Promise.resolve(4), {}), {})'),
  print(
    'traps',
    "new Proxy({ a: 1 }, { getPrototypeOf() { console.log('trap'); return Promise.prototype; } })",
  ),
  print(
    'subclass',
    "class P extends Promise { constructor(f) { console.log('made'); super(f); } }; P.resolve(1)",
  ),
  print(
    'own-constructor',
    "Object.defineProperty(Promise.resolve(1), 'constructor', { get() { console.log('read'); }, configurable: true, enumerable: true })",
  ),
  print('frozen', 'Object.freeze(Promise.resolve([1]))'),
  print('pending', 'new Promise(() => {})'),
];

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: sequential.length,
  nodeCliEval: { sequential },
};

export default c;
