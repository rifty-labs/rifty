import type { ParityCase } from '../../src/types.ts';

/** The methods live on `Console.prototype`; the constructor binds the ones it finds on the instance. */
const c: ParityCase = {
  code: `
    const { Console } = require('node:console');
    const { Writable } = require('node:stream');
    const { inspect } = require('node:util');
    const show = (...words) => console.log(...words);
    const sink = (tag) =>
      new Writable({ decodeStrings: false, write: (text, encoding, done) => { show(tag, JSON.stringify(text)); done(); } });
    const refused = (run) => { try { show('ran', run()); } catch (error) { show(error.name); } };

    class Logger extends Console {
      log(...a) { super.log('prefix', ...a); }
      warn(...a) { super.warn('W', ...a); }
      error(...a) { super.error('E', String(a[0]).split('\\n')[0]); }
    }
    const logger = new Logger(sink('out'), sink('err'));
    logger.log('x');
    logger.group('g');
    logger.log('in');
    logger.info('not log');
    logger.groupEnd();
    logger.groupCollapsed('gc');
    logger.groupEnd();
    logger.dirxml('not log either');
    logger.count();
    logger.table([1]);
    logger.table(5);
    logger.assert(false, 'no');
    logger.assert(true, 'yes');
    logger.trace('t');
    logger.time('a');
    const { log } = logger;
    log('taken');
    show(log.name, Object.hasOwn(logger, 'log'), log === Logger.prototype.log);
    show(logger instanceof Logger, Object.getPrototypeOf(logger) === Logger.prototype, inspect(Logger));
    class Deeper extends Logger { log(...a) { super.log('deeper', ...a); } }
    new Deeper(sink('deep')).group('g');
    class Timed extends Console { log(...a) { super.log(a.length, a[0], a[1], ...a.slice(3)); } }
    const timed = new Timed(sink('timed'));
    timed.time('t');
    timed.timeLog('t', 'more', 1);
    timed.timeEnd('t');

    const made = new Console(sink('made'));
    made.log = (...a) => show('own', ...a);
    made.group('via');
    made.count();
    made.groupEnd();
    made.info('i');
    class Field extends Console { log = (...a) => show('field', ...a); }
    new Field(sink('field')).group('g');
    class Early extends Console { constructor(stream) { super(stream); this.warn('in the constructor'); } warn(...a) { super.warn('early', ...a); } }
    new Early(sink('early'));
    Logger.prototype.log = () => show('late');
    logger.log('bound when made');

    const methods = Object.keys(Console.prototype);
    show(methods.join());
    show(Object.keys(new Console(sink(''))).join());
    show(methods.map((key) => Console.prototype[key].name + Console.prototype[key].length).join());
    show(methods.map((key) => made[key].name + made[key].length).join());
    const same = require('node:console');
    show(Object.keys(same).filter((key) => methods.includes(key)).map((key) => key + same[key].name).join());
    show(Console.prototype.dirxml === Console.prototype.log, Console.prototype.groupCollapsed === Console.prototype.group);
    show(Console, Console.length, Console.name, Console.prototype.constructor === Console);
    show(Object.getOwnPropertyDescriptor(Console, Symbol.hasInstance).enumerable);

    const called = Console(sink('called'), sink('called err'));
    called.log('without new');
    called.warn('its second stream');
    show(called instanceof Console, called.constructor === Console);
    function Old(stream) { return Reflect.construct(Console, [stream], Old); }
    Old.prototype = Object.create(Console.prototype);
    Old.prototype.log = function (...a) { Console.prototype.log.call(this, 'old', ...a); };
    new Old(sink('old')).group('g');
    Console.prototype.info.call(Object.create(made), 'derived');

    Console.prototype.extra = function (word) { this.log('extra', word); };
    const extended = new Console(sink('extended'));
    const { extra } = extended;
    extra('bound too');
    show(Object.keys(extended).at(-1), extra.name, 'extra' in same);
    delete Console.prototype.extra;
    refused(() => new (class extends Console { get log() { return 5; } })(sink('')));
    refused(() => Console.prototype.log.call({}, 1));
  `,
};

export default c;
