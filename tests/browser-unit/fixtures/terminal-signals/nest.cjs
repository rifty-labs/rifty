require('reflect-metadata');
const { Controller, Get, Injectable, Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
class Db {
  async onModuleDestroy() {
    await new Promise((resolve) => setTimeout(resolve, 100));
    console.log('db closed');
  }
  onApplicationShutdown(signal) {
    console.log(`shutdown ${signal}`);
  }
}
Injectable()(Db);
class Home {
  get() {
    return 'hello';
  }
}
Get()(Home.prototype, 'get', Object.getOwnPropertyDescriptor(Home.prototype, 'get'));
Controller()(Home);
class App {}
Module({ controllers: [Home], providers: [Db] })(App);
(async () => {
  const app = await NestFactory.create(App, { logger: false });
  app.enableShutdownHooks();
  await app.listen(4312);
  console.log('RD');
})();
