import ts from 'typescript';

/** A Nest application as `nest new` lays it out: a route of it fails in a service. */
const SOURCES: Readonly<Record<string, string>> = {
  'app.service': `import { Injectable } from '@nestjs/common';

interface Order {
  id: string;
}

@Injectable()
export class AppService {
  find(order: Order): string {
    throw new TypeError(\`no order \${order.id}\`);
  }
}
`,
  'app.controller': `import { Controller, Get, Param } from '@nestjs/common';
import { AppService } from './app.service';

@Controller('orders')
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get(':id')
  find(@Param('id') id: string): string {
    return this.appService.find({ id });
  }
}
`,
  'app.module': `import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';

@Module({ controllers: [AppController], providers: [AppService] })
export class AppModule {}
`,
  main: `import { once } from 'node:events';
import { type IncomingMessage, get } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  await app.listen(3000);
  const [response]: [IncomingMessage] = await once(get('http://localhost:3000/orders/7'), 'response');
  console.log('answered', response.statusCode, (await response.toArray()).join(''));
  await app.close();
}
bootstrap();
`,
};

/** `dist` as `nest build` writes it (tsc, `sourceMap: true`), without `src`: what a deploy carries. */
export const sourceMapApp: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(SOURCES).flatMap(([name, source]) => {
    const { outputText, sourceMapText } = ts.transpileModule(source, {
      fileName: `${name}.ts`,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2023,
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
        sourceMap: true,
      },
    });
    const map = { ...JSON.parse(sourceMapText as string), sources: [`../src/${name}.ts`] };
    return [
      [`dist/${name}.js`, outputText],
      [`dist/${name}.js.map`, JSON.stringify(map)],
    ];
  }),
);

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[\\d;]*m`, 'gu');

/** The log's lines about the failed request that are the program's, from its own directory on. */
export const sourceMapAppLines = (log: string): string[] =>
  log
    .replaceAll(ANSI, '')
    .split('\n')
    .filter((line) => /TypeError: no order|src\/app\.|^answered/u.test(line))
    .map((line) => line.replace(/^.*(?=TypeError)|\/\S*\/(?=src\/)/u, '').trim());
