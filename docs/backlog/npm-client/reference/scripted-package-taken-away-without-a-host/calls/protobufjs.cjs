const protobuf = require('protobufjs');
const { root } = protobuf.parse(
  'syntax = "proto3"; message M { string name = 1; repeated int32 ids = 2; }',
);
const M = root.lookupType('M');
const bytes = M.encode(M.create({ name: 'rifty', ids: [1, 300] })).finish();
const back = M.toObject(M.decode(bytes));
if (back.name !== 'rifty' || back.ids.join() !== '1,300')
  throw new Error(`wrong answer ${JSON.stringify(back)}`);
console.log(`WORKS ${bytes.length} bytes there and back`);
