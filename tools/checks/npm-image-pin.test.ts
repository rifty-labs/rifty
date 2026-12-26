/** The npm image's pins hold for the image this tree builds (ADR-0612, ADR-0684). */
import { expect, it } from 'vitest';
import { NPM_IMAGE_PIN_HINT, npmImagePinDrift } from '../publishing/npm-image-pin.mjs';

it('pins the npm image this tree builds: its files and the loader analysis of them', () => {
  const drift = [...npmImagePinDrift().keys()].map((file) => file.pathname);
  expect(drift, NPM_IMAGE_PIN_HINT).toEqual([]);
}, 60_000);
