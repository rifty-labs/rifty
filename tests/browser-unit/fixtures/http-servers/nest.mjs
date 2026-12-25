import 'reflect-metadata';
import { Controller, Get, Module, NotFoundException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { get } from './get.mjs';

class Cats {
  all() {
    return [{ name: 'Tom' }];
  }
  none() {
    throw new NotFoundException('no cat');
  }
}
const route = (path, name) =>
  Get(path)(Cats.prototype, name, Object.getOwnPropertyDescriptor(Cats.prototype, name));
route('/', 'all');
route('/none', 'none');
Controller('cats')(Cats);
class App {}
Module({ controllers: [Cats] })(App);

for (const Adapter of [ExpressAdapter, FastifyAdapter]) {
  const app = await NestFactory.create(App, new Adapter(), { logger: false });
  await app.listen(4392, '127.0.0.1');
  console.log(Adapter.name, await get(4392, '/cats'), await get(4392, '/cats/none'));
  await app.close();
}
