import { expect, test } from 'vitest';
import { label } from './label.js';

test('label', () => expect(label(1)).toBe('circle'));
