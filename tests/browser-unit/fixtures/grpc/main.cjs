// @grpc/grpc-js in a program: it loads, a server is made, and HTTP/2 is the first thing refused.
const grpc = require('@grpc/grpc-js');
const http = require('node:http');

const to = (value) => Buffer.from(JSON.stringify(value));
const from = (bytes) => JSON.parse(bytes);
const service = {
  hi: {
    path: '/S/Hi',
    requestStream: false,
    responseStream: false,
    requestSerialize: to,
    responseSerialize: to,
    requestDeserialize: from,
    responseDeserialize: from,
  },
};
const server = new grpc.Server();
server.addService(service, { hi: (_call, done) => done(null, 'hi') });
server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (error, port) => {
  console.log('server', error?.message, port);
  // A port that takes the connection.
  const plain = http.createServer().listen(0, () => {
    const Client = grpc.makeClientConstructor(service, 'S');
    const client = new Client(
      `localhost:${plain.address().port}`,
      grpc.credentials.createInsecure(),
    );
    client.hi('x', { deadline: Date.now() + 5000 }, (failure) => {
      console.log('client', failure.code, /Not implemented: http2\.\w+/.exec(failure.message)?.[0]);
      process.exit();
    });
  });
});
