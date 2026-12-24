import { invalidArgType, outOfRange } from '@riftydev/io/internal';

const MAX_TIMEOUT = 2 ** 31 - 1;

let family = true;
let attemptTimeout = 250;

/**
 * Node's process-wide Happy Eyeballs defaults. The browser picks the address family of every
 * connection rifty makes, so they are kept and read back, and steer nothing.
 */
export const autoSelectFamilyDefaults = {
  getDefaultAutoSelectFamily(): boolean {
    return family;
  },
  setDefaultAutoSelectFamily(value: boolean): void {
    if (typeof value !== 'boolean') {
      throw invalidArgType('"value" argument', 'of type boolean', value);
    }
    family = value;
  },
  getDefaultAutoSelectFamilyAttemptTimeout(): number {
    return attemptTimeout;
  },
  setDefaultAutoSelectFamilyAttemptTimeout(value: number): void {
    if (typeof value !== 'number') {
      throw invalidArgType('"value" argument', 'of type number', value);
    }
    if (!Number.isInteger(value)) throw outOfRange('value', 'an integer', value);
    if (value < 1 || value > MAX_TIMEOUT) {
      throw outOfRange('value', `>= 1 && <= ${MAX_TIMEOUT}`, value);
    }
    attemptTimeout = Math.max(value, 10);
  },
};
