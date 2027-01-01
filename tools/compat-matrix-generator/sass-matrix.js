import { readFile } from 'node:fs/promises';

const sassPolicyUrl = new URL('../shadow-registry/sass-embedded-policy.json', import.meta.url);

function sassPolicyRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`sass-embedded policy: ${label} must be an object`);
  }
  return value;
}

function sassPolicyString(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`sass-embedded policy: ${label} must be a non-empty string`);
  }
  return value;
}

function sassPolicyArray(value, label) {
  if (!Array.isArray(value)) {
    throw new Error(`sass-embedded policy: ${label} must be an array`);
  }
  return value;
}

function sassSurfaceStatus(value, label) {
  if (value === 'supported') return '✅';
  if (value === 'partial') return '⚠️';
  throw new Error(`sass-embedded policy: ${label} must be supported or partial`);
}

function buildSassMatrix(policyValue) {
  const policy = sassPolicyRecord(policyValue, 'root');
  if (policy.schema !== 1) throw new Error('sass-embedded policy: schema must be 1');
  if (policy.api !== 'sass-embedded') {
    throw new Error('sass-embedded policy: api must be sass-embedded');
  }
  if (policy.state !== 'contract-red' && policy.state !== 'final-green') {
    throw new Error('sass-embedded policy: state must be contract-red or final-green');
  }
  const finalGreen = policy.state === 'final-green';
  const source = sassPolicyString(policy.source, 'source');
  const proven = sassPolicyArray(policy.provenVersions, 'provenVersions').map((value, index) =>
    sassPolicyString(value, `provenVersions[${index}]`),
  );

  const surfaces = sassPolicyArray(policy.surfaces, 'surfaces').map((value, index) => {
    const entry = sassPolicyRecord(value, `surfaces[${index}]`);
    return [
      sassPolicyString(entry.surface, `surfaces[${index}].surface`),
      sassSurfaceStatus(entry.status, `surfaces[${index}].status`),
      sassPolicyString(entry.notes, `surfaces[${index}].notes`),
    ];
  });
  const divergence = sassPolicyRecord(policy.divergence, 'divergence');
  const divergenceRow = [
    sassPolicyString(divergence.surface, 'divergence.surface'),
    '⚠️',
    sassPolicyString(divergence.notes, 'divergence.notes'),
  ];
  sassPolicyString(divergence.id, 'divergence.id');
  sassPolicyString(divergence.behavior, 'divergence.behavior');

  const unsupported = sassPolicyArray(policy.unsupported, 'unsupported').map((value, index) => {
    const entry = sassPolicyRecord(value, `unsupported[${index}]`);
    const surface = sassPolicyString(entry.surface, `unsupported[${index}].surface`);
    const notes = sassPolicyString(entry.notes, `unsupported[${index}].notes`);
    if (entry.kind === 'runtime-throw') {
      const feature = sassPolicyString(entry.feature, `unsupported[${index}].feature`);
      return [surface, '❌', `${notes} Throws \`NotImplementedError('${feature}')\`.`];
    }
    // Not a gap of one call that one NotImplementedError names: the notes say what happens.
    if (entry.kind === 'not-replaced') {
      if (Object.hasOwn(entry, 'feature')) {
        throw new Error(`sass-embedded policy: unsupported[${index}] not-replaced has a feature`);
      }
      return [surface, '❌', notes];
    }
    if (entry.kind !== 'not-published') {
      throw new Error(
        `sass-embedded policy: unsupported[${index}].kind must be runtime-throw, not-replaced or not-published`,
      );
    }
    if (Object.hasOwn(entry, 'feature')) {
      throw new Error(`sass-embedded policy: unsupported[${index}] not-published has a feature`);
    }
    return [surface, '❌', notes];
  });
  const tests = sassPolicyArray(policy.tests, 'tests').map(
    (value, index) => `\`${sassPolicyString(value, `tests[${index}]`)}\``,
  );
  const limitations = sassPolicyArray(policy.limitations, 'limitations').map((value, index) =>
    sassPolicyString(value, `limitations[${index}]`),
  );

  return {
    file: 'sass-embedded.md',
    title: 'Compatibility matrix — sass-embedded',
    intro: `\`sass-embedded\` of the version asked for, under its own name, runs as a facade over \`${source}\` of the same version; proven against real Node for ${proven.join(' and ')}. ${
      finalGreen
        ? 'Vite is proven in Chromium too.'
        : 'Proof against real Node and Chromium is pending.'
    }`,
    rows: [...surfaces, divergenceRow, ...unsupported],
    tests,
    limitations,
  };
}

export const sassMatrix = buildSassMatrix(JSON.parse(await readFile(sassPolicyUrl, 'utf8')));
