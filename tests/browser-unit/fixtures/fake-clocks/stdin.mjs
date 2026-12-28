// A program under sinon's clock reads its stdin and ends by itself.
import sinon from 'sinon';

// Not `nextTick`: with it faked Node's own streams and `http` stop too.
sinon.useFakeTimers({ toNotFake: ['nextTick'] });
let text = '';
for await (const part of process.stdin.setEncoding('utf8')) text += part;
console.log('read', JSON.stringify(text), performance.now());
