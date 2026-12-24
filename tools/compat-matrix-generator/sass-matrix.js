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
  const version = sassPolicyString(policy.version, 'version');
  const source = sassPolicyRecord(policy.source, 'source');
  const sourcePackage = sassPolicyString(source.package, 'source.package');
  const sourceVersion = sassPolicyString(source.version, 'source.version');
  const admission = sassPolicyRecord(policy.admission, 'admission');
  if (admission.kind !== 'exact-only') {
    throw new Error('sass-embedded policy: admission.kind must be exact-only');
  }
  sassPolicyString(admission.unsupportedFeature, 'admission.unsupportedFeature');

  const surfaces = sassPolicyArray(policy.surfaces, 'surfaces').map((value, index) => {
    const entry = sassPolicyRecord(value, `surfaces[${index}]`);
    return [
      sassPolicyString(entry.surface, `surfaces[${index}].surface`),
      '⚠️', // exact-only admission: an exact-version ceiling (AGENTS.md §Fidelity)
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
    if (entry.kind !== 'not-published') {
      throw new Error(
        `sass-embedded policy: unsupported[${index}].kind must be runtime-throw or not-published`,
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
    intro: `Exact install-only facade claim for \`sass-embedded@${version}\` over \`${sourcePackage}@${sourceVersion}\`; every supported row is an exact-version ceiling (⚠️): admission is exact-only. ${
      finalGreen
        ? 'Proven against real Node and Chromium.'
        : 'Proof against real Node and Chromium is pending.'
    }`,
    rows: [...surfaces, divergenceRow, ...unsupported],
    tests,
    limitations,
  };
}

export const sassMatrix = buildSassMatrix(JSON.parse(await readFile(sassPolicyUrl, 'utf8')));
