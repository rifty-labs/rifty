import basicSsl from '@vitejs/plugin-basic-ssl';
// The page asks over the hot update socket and hears the answer.
const answers = {
  name: 'answers',
  configureServer: ({ ws }) => ws.on('ask', (word, client) => client.send('told', `${word}, too`)),
};
export default { plugins: [basicSsl(), answers], server: { port: 5199, strictPort: true } };
