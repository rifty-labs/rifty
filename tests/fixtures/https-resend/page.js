// What a page of one scene of `server.cjs` gets, and what its server saw. Run in Chromium on the
// host, and in rifty's preview frame. A request that fails: Chromium's `TypeError`; rifty's preview
// answers a lost connection with its own 502 (`x-rifty-preview-error`, service-worker
// `previewErrorResponse`): both are `fails` here, the page gets no answer of the server in either.
async (scene) => {
  const failed = (r) => r.status === 502 && r.headers.has('x-rifty-preview-error');
  const ask = async (url, init) => {
    let r;
    try {
      r = await fetch(url, { cache: 'no-store', ...init });
    } catch {
      return 'fails';
    }
    if (failed(r)) return 'fails';
    try {
      return `${r.status} ${await r.text()}`;
    } catch {
      return `${r.status}, its body fails`;
    }
  };
  const said = [];
  const run = async (name, url, init) => said.push(`${name}: ${await ask(url, init)}`);
  const post = (body, more) => ({ method: 'POST', body, ...more });
  if (scene === 'reused') {
    await run('warm', '/ok');
    await run('idle connection closed, then GET', '/ok?id=a&close');
    // Its end is told by then, or the request finds the connection gone: once, on a new one, either way.
    await new Promise((r) => setTimeout(r, 300));
    await run('after it', '/ok?id=a2');
    for (const [name, url, init] of [
      ['GET, dropped unanswered', '/drop?id=g'],
      ['POST, dropped unanswered', '/drop?id=p', post('form')],
      ['GET, part of the head', '/head-part?id=h'],
      ['GET, the head alone', '/head?id=c'],
      ['GET, part of the body', '/body-part?id=d'],
      // A page cannot say it: `Expect` is a forbidden request header.
      [
        'POST with Expect: 100-continue',
        '/drop?id=e',
        post('x', { headers: { expect: '100-continue' } }),
      ],
    ]) {
      await run('warm', '/ok');
      await run(name, url, init);
    }
  } else if (scene === 'fresh') {
    for (const [name, url, init] of [
      ['GET, dropped unanswered', '/drop?id=g'],
      ['POST, dropped unanswered', '/drop?id=p', post('form')],
      ['GET, part of the head', '/head-part?id=h'],
      ['GET, the head alone', '/head?id=c'],
      ['GET, part of the body', '/body-part?id=d'],
    ])
      await run(name, url, init);
  } else {
    // Three connections at once, then each of them dropped in turn.
    said.push(
      `three at once: ${(await Promise.all([1, 2, 3].map(() => ask('/hold?id=h')))).join(', ')}`,
    );
    await run('GET, every reused connection dropped', '/drop?id=f');
    await run('POST, every reused connection dropped', '/drop?id=fp', post('form'));
  }
  const seen = await fetch('/seen', { cache: 'no-store' }).then((r) => r.json());
  return [...said, ...seen.map((line) => `  server: ${line}`)];
};
