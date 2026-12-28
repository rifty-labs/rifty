// A program under sinon's clock reads its stdin and ends by itself.
import sinon from 'sinon';

sinon.useFakeTimers({ toNotFake: ['nextTick'] });
let text = '';
for await (const part of process.stdin.setEncoding('utf8')) text += part;
console.log('read', JSON.stringify(text), performance.now());
